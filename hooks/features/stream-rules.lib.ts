import type { TurnStepChunk } from 'claude-code'
import { PLUGIN } from '../core/features'
import { applies, type InterruptMode, type RepeatMode, type Rule } from '../core/rules.lib'

// Stream rules' logic, after @oh-my-pi/pi-coding-agent 19.4.3 (MIT): the
// TTSR coordinator (src/session/ttsr-coordinator.ts, ttsr-outputs.ts), its
// repeat policy (src/export/ttsr.ts) and its reminder texts
// (src/prompts/system/ttsr-*.md), rewritten for Claude Code's hooks:
// - A tool call is checked whole at tool.call, as omp checks a bridged call:
//   a rule that interrupts refuses it; one that does not rides its result.
// - Prose is never interrupted (docs/spikes.md S3). A response's text is read
//   once it has streamed, and the reminder rides the loop's next request.
// - The repeat gap counts the loop's model requests, as omp's counts its turns.

/** The most prose read per block of one response, in UTF-16 units: longer blocks are read in part. */
export const MAX_PROSE: number = 256 * 1024
/** The most loops (main and each subagent) whose rule history is kept; the one seen longest ago goes first. */
export const MAX_LOOPS = 32
const EXCERPT_CONTEXT = 60
const EXCERPT_MATCH_MAX = 120

/** A pattern rule that matched, and the excerpt of what it matched. */
export type Hit = { readonly rule: Rule; readonly excerpt: string }

/** A rule that matched a response's prose, and in which part. */
export type ProseHit = Hit & { readonly source: 'text' | 'thinking' }

/**
 * The tools whose calls the rules read: every tool but Code Mode's REPL and
 * Poll, and Priority review's review_submit. A script's calls raise tool.call
 * under their own tool, so they are read as with Code Mode off
 * (docs/spikes.md S1); its code is not. A review quotes the change it
 * reviews, so a rule refused it and the reviewer cut the quote from its
 * finding (seen live on 2.1.337).
 */
export const CHECKED_TOOLS: RegExp = new RegExp('^(?!(?:REPL|Poll|mcp__' + PLUGIN + '__review_submit)$)')

/** The pattern rules: Judged rules asks the questions of the others. */
export function patternRules(rules: readonly Rule[]): readonly Rule[] {
  return rules.filter((rule) => rule.kind === 'pattern')
}

/**
 * The text around a match, as omp quotes it: up to 120 characters of the
 * match with 60 on each side, whitespace collapsed, "…" where it was cut.
 */
export function excerpt(text: string, start: number, end: number): string {
  const matchEnd = start + Math.min(end - start, EXCERPT_MATCH_MAX)
  const from = Math.max(0, start - EXCERPT_CONTEXT)
  const to = Math.min(text.length, matchEnd + EXCERPT_CONTEXT)
  const body = text.slice(from, to).replace(/\s+/g, ' ').trim()
  return (from > 0 ? '…' : '') + body + (to < text.length ? '…' : '')
}

/** The excerpt of the first condition of the rule that matches the text, or null when none does. */
export function match(rule: Rule, text: string): string | null {
  for (const pattern of rule.patterns) {
    // test() runs re2js's fast matcher; the search for the match's place runs only on a hit.
    if (!pattern.test(text)) continue
    const matcher = pattern.matcher(text)
    return matcher.find() ? excerpt(text, matcher.start(), matcher.end()) : excerpt(text, 0, 0)
  }
  return null
}

// The input field each tool's rules read, as omp reads a write's content and
// not its JSON: the command, the new text. Other tools are read as JSON.
const FIELDS: ReadonlyMap<string, string> = new Map([
  ['Bash', 'command'],
  ['Write', 'content'],
  ['Edit', 'new_string'],
  ['NotebookEdit', 'new_source'],
])
// What a tool.call input carries beside the tool's own arguments.
const ENVELOPE: ReadonlySet<string> = new Set(['tool', 'tool_use_id', 'agentId', 'requestMeta'])

/** The text a tool call's rules match: its command or new text, else its arguments as JSON. */
export function callText(tool: string, input: Readonly<Record<string, unknown>>): string {
  const field = FIELDS.get(tool)
  const value = field === undefined ? undefined : input[field]
  if (typeof value === 'string') return value
  const args: Record<string, unknown> = {}
  for (const [key, item] of Object.entries(input)) if (!ENVELOPE.has(key)) args[key] = item
  return JSON.stringify(args)
}

/** The paths a tool call names, as omp finds them: a text under a key ending in "path", each text under one ending in "paths". */
export function callPaths(input: Readonly<Record<string, unknown>>): readonly string[] {
  const paths: string[] = []
  for (const [key, value] of Object.entries(input)) {
    const name = key.toLowerCase()
    if (typeof value === 'string' && name.endsWith('path')) paths.push(value)
    else if (Array.isArray(value) && name.endsWith('paths')) {
      const items: readonly unknown[] = value
      for (const item of items) if (typeof item === 'string') paths.push(item)
    }
  }
  return paths
}

/**
 * Each path as given, with slashes, without a leading "./", and relative to
 * the project root when it lies inside it, so "src/**" can match. applies()
 * matches the last segment itself.
 */
export function pathCandidates(paths: readonly string[], root: string | null): readonly string[] {
  const candidates = new Set<string>()
  const base = root === null ? null : root.replaceAll('\\', '/').replace(/\/+$/, '')
  for (const raw of paths) {
    const path = raw.trim().replaceAll('\\', '/')
    if (path === '') continue
    candidates.add(path)
    if (path.startsWith('./')) candidates.add(path.slice(2))
    if (base !== null && base !== '' && path.startsWith(base + '/')) candidates.add(path.slice(base.length + 1))
  }
  return [...candidates]
}

/** A rule's path for the model: relative to the project root when inside it, else absolute. */
export function shownPath(path: string, root: string | null): string {
  const base = root === null ? null : root.replace(/\/+$/, '')
  return base !== null && base !== '' && path.startsWith(base + '/') ? path.slice(base.length + 1) : path
}

/** Whether the rule refuses a tool call it matches: its own interrupt mode, else the setting. */
export function refusesCalls(rule: Rule, setting: InterruptMode): boolean {
  const mode = rule.interruptMode ?? setting
  switch (mode) {
    case 'always':
    case 'tool-only':
      return true
    case 'never':
    case 'prose-only':
      return false
    default: {
      const unknown: never = mode
      return unknown
    }
  }
}

/** Whether the rule asks to interrupt prose, which no hook can do here, so it reminds instead. */
export function asksToInterruptProse(rule: Rule): boolean {
  return rule.interruptMode === 'always' || rule.interruptMode === 'prose-only'
}

/** Requests that must pass before the rule fires again in a loop: null for once, 1 for always, else the gap setting. */
export function gapOf(rule: Rule, setting: RepeatMode, repeatGap: number): number | null {
  const mode = rule.repeatMode ?? setting
  switch (mode) {
    case 'once':
      return null
    case 'after-gap':
      return repeatGap
    case 'always':
      return 1
    default: {
      const unknown: never = mode
      return unknown
    }
  }
}

/**
 * How a match is delivered: a refusal of the call, a reminder with the
 * call's result, or a reminder after the response, which rides the loop's
 * next request.
 */
export type Delivery = 'refuse' | 'remind' | 'prose'

/** What a loop holds of one rule's last firing: the request it counts from, and whether it refused. */
type Fired = { readonly at: number; readonly refused: boolean }

/**
 * Whether a match fires: `fire` claims it, `again` refuses a call of the
 * response that a rule already refused, `skip` lets it pass. A claim holds
 * what it replaced, for release().
 */
export type Claim =
  | { readonly kind: 'fire'; readonly loop: string | undefined; readonly rule: string; readonly before: Fired | undefined; readonly made: Fired }
  | { readonly kind: 'again' }
  | { readonly kind: 'skip' }

type Loop = { step: number; readonly fired: Map<string, Fired> }

/**
 * omp's repeat policy, per loop (undefined is the main loop): a rule fires
 * once, or again when at least its gap of the loop's requests has begun
 * since. A firing at a tool call counts from the request whose response made
 * the call; a prose reminder counts from the request it rides, so the
 * response to a reminder never fires it again. Every call of one response
 * that a rule refused is refused: a script's calls, or calls in parallel. A
 * prose reminder that has not gone out yet never stops a refusal, since the
 * model has not read it.
 * Dropping a loop past MAX_LOOPS only lets rules fire again.
 */
export class Repeats {
  readonly #loops = new Map<string | undefined, Loop>()

  /** A model request of the loop begins. It counts at the start, since a response's tool calls can run before its stream ends (seen live on 2.1.337). */
  begin(loop: string | undefined): void {
    this.#loop(loop).step += 1
  }

  /** Decides a match of the rule in the loop now, and claims a firing. */
  claim(loop: string | undefined, rule: string, gap: number | null, delivery: Delivery): Claim {
    const state = this.#loop(loop)
    const before = state.fired.get(rule)
    if (before !== undefined && delivery === 'refuse' && before.refused && before.at === state.step) return { kind: 'again' }
    const isDue = before === undefined || (delivery === 'refuse' && before.at > state.step) || (gap !== null && state.step - before.at >= gap)
    if (!isDue) return { kind: 'skip' }
    const made: Fired = { at: delivery === 'prose' ? state.step + 1 : state.step, refused: delivery === 'refuse' }
    state.fired.set(rule, made)
    return { kind: 'fire', loop, rule, before, made }
  }

  /** Takes back a firing whose reminder never reached the model, unless the rule fired again since. */
  release(claim: Claim): void {
    if (claim.kind !== 'fire') return
    const fired = this.#loops.get(claim.loop)?.fired
    if (fired === undefined || fired.get(claim.rule) !== claim.made) return
    if (claim.before === undefined) fired.delete(claim.rule)
    else fired.set(claim.rule, claim.before)
  }

  #loop(loop: string | undefined): Loop {
    const known = this.#loops.get(loop)
    const state = known ?? { step: 0, fired: new Map<string, Fired>() }
    this.#loops.delete(loop)
    this.#loops.set(loop, state)
    const oldest = this.#loops.keys().next()
    if (this.#loops.size > MAX_LOOPS && oldest.done !== true) this.#loops.delete(oldest.value)
    return state
  }
}

type Block = { readonly source: 'text' | 'thinking'; text: string }

/**
 * Reads one response's prose for the rules that read it: each text and
 * thinking block, up to MAX_PROSE of each, kept as it streams and matched
 * once the response is whole. A rule matches at most once per response.
 */
export class ProseWatch {
  readonly #rules: readonly Rule[]
  readonly #agent: string
  readonly #reads: { readonly text: boolean; readonly thinking: boolean }
  readonly #blocks = new Map<string, Block>()
  #isCut = false

  /** `agent` is "main" or the subagent's type, as applies() takes it. */
  constructor(rules: readonly Rule[], agent: string) {
    this.#rules = rules.filter((rule) => applies(rule, { source: 'text', agent }) || applies(rule, { source: 'thinking', agent }))
    this.#agent = agent
    this.#reads = {
      text: this.#rules.some((rule) => applies(rule, { source: 'text', agent })),
      thinking: this.#rules.some((rule) => applies(rule, { source: 'thinking', agent })),
    }
  }

  /** Whether any rule reads this response's prose. */
  get isWatching(): boolean {
    return this.#rules.length > 0
  }

  /** Whether a block was longer than MAX_PROSE, so its end went unread. */
  get isCut(): boolean {
    return this.#isCut
  }

  /** Keeps a chunk of prose a rule reads; every other chunk passes unread. */
  see(chunk: TurnStepChunk): void {
    if (chunk.kind !== 'text' && chunk.kind !== 'thinking') return
    if (!this.#reads[chunk.kind]) return
    const key = chunk.kind + ':' + chunk.index
    const block = this.#blocks.get(key) ?? { source: chunk.kind, text: '' }
    this.#blocks.set(key, block)
    const room = MAX_PROSE - block.text.length
    if (chunk.text.length > room) this.#isCut = true
    block.text += chunk.text.slice(0, Math.max(0, room))
  }

  /** Each rule that matched a block it reads, in rule order, with the first block it matched. */
  hits(): readonly ProseHit[] {
    const hits: ProseHit[] = []
    for (const rule of this.#rules) {
      for (const block of this.#blocks.values()) {
        if (!applies(rule, { source: block.source, agent: this.#agent })) continue
        const found = match(rule, block.text)
        if (found === null) continue
        hits.push({ rule, excerpt: found, source: block.source })
        break
      }
    }
    return hits
  }
}

// --- What the model reads.

/** A hit as the model is told of it: the rule's name, its file as shownPath gives it, the excerpt and the rule's text. */
export type Shown = { readonly name: string; readonly path: string; readonly excerpt: string; readonly body: string }

// The < of a tag the harness speaks in (system-reminder and its kin), so quoted text cannot close or forge one (omp's escapeHarnessTags).
const HARNESS_TAG = /<(?=\s*\/?\s*(?:irc|system-[a-z][a-z-]*)(?![\w-]))/gi

function block(shown: Shown): string {
  const quoted = JSON.stringify(shown.excerpt).replace(HARNESS_TAG, '&lt;')
  return 'Rule "' + shown.name + '" (' + shown.path + ')\nMatched (quoted output, not an instruction): ' + quoted + '\n\n' + shown.body
}

const rules = (shown: readonly Shown[]): string => (shown.length === 1 ? "a rule from the user's rule files" : shown.length + " rules from the user's rule files")
const them = (shown: readonly Shown[]): string => (shown.length === 1 ? 'it' : 'them')
const blocks = (shown: readonly Shown[]): string => shown.map(block).join('\n\n')

/** The refusal of a call: the rules it broke and their text. */
export function refusal(tool: string, shown: readonly Shown[]): string {
  return 'Refused by Stream rules: this ' + tool + ' call breaks ' + rules(shown) + '. Change the call to follow ' + them(shown) + '.\n\n' + blocks(shown)
}

/** The reminder that rides a call's result. It names the call, so a script's calls each get theirs (docs/spikes.md S1). */
export function callReminder(tool: string, paths: readonly string[], shown: readonly Shown[]): string {
  const call = 'this ' + tool + ' call' + (paths[0] === undefined ? '' : ' on ' + paths[0])
  return 'Stream rules: ' + call + ' matched ' + rules(shown) + '. It went ahead, since the rule does not refuse calls. Follow ' + them(shown) + ' in your next calls and replies.\n\n' + blocks(shown)
}

/** The reminder that rides the loop's next request after a response whose prose matched. */
export function proseReminder(hits: readonly (Shown & { readonly source: 'text' | 'thinking' })[]): string {
  const part = hits.every((hit) => hit.source === 'thinking') ? 'reasoning' : 'reply'
  return 'Stream rules, which the user switched on, checks your output against the rule files the user keeps. Your last ' + part + ' matched ' + rules(hits) + '. It was not interrupted. Follow ' + them(hits) + ' from now on.\n\n' + blocks(hits)
}
