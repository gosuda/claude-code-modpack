import type { EngineInterface, ModelCompleteRequest, ModelCompleteResult, On } from 'claude-code'
import { PLUGIN } from '../core/features'
import type { Enabled, FeatureContext } from '../core/install'
import type { Outbound } from '../core/outbound'
import { oneLine } from '../core/receipts'
import {
  CONSOLIDATE_SCHEMA,
  CONSOLIDATE_SYSTEM,
  EXTRACT_SCHEMA,
  EXTRACT_SYSTEM,
  USAGE,
  admitDeltas,
  appendDeltas,
  applyConsolidation,
  claim,
  consolidationInput,
  decisionId,
  deleteDecision,
  extractionInput,
  isDue,
  listing,
  readCommand,
  readConsolidation,
  readMemory,
  sectionText,
  standingLine,
  storeKey,
  updateMemory,
  withFailure,
  worthReading,
  type Memory,
  type Row,
  type Section,
  type Updated,
  type VersionedStore,
} from './decision-memory.lib'

const SECTION_ID = PLUGIN + ':decision-memory'
const COMMAND = 'decisions'
// A person's prompt alone: a plugin's prompt, a notification or another session's message holds no decision of theirs.
const PEOPLE = /^(?:composer|bridge|sdk)$/
// How often each session checks whether a consolidation is due (omp's scheduler tick).
const TICK_MS = 60_000
// A headless run waits at most 30 s at its exit for the work it registered (session.waitUntil).
const EXTRACT_MS = 25_000
const CONSOLIDATE_MS = 120_000
const CONTEXT_ROWS = 12
// omp's 6,000-token project docs digest, at four characters a token.
const MAX_DOCS = 24_000
// Prompts read faster than the model answers wait in line; past this many, one is skipped.
const MAX_WAITING = 4
const LABEL = 'cc-modpack decision memory'

/**
 * One load's Decision memory: the record's section, read once and redacted
 * once, so the prompt holds the same bytes all session; the extractions in
 * line; and whether this load is consolidating.
 */
type Load = {
  readonly settings: Enabled<'decision_memory'>
  readonly fellBack: (note: string) => void
  readonly outbound: Outbound
  note: (text: string) => void
  reading: Promise<Section | null> | null
  section: Section | null
  fixed: Promise<string | null> | null
  line: Promise<void>
  waiting: number
  consolidating: boolean
  /** Set once the model calls stop for this load (complete), with why. */
  halted: string | null
}

// This load's state, for startDecisionMemory. A reload runs a fresh module.
let current: Load | null = null

/**
 * Keeps the decisions a person's prompts make, per project, and brings them
 * into new sessions. Each prompt is read after it entered the session, off
 * its path: the extraction model gets it through the outbound gate, and the
 * deltas it admits wait in the project's $.store record until a
 * consolidation folds them into the list (startDecisionMemory checks every
 * minute, and each extraction checks after it lands). The prompt section is
 * the list as session start read it, redacted at the first compose and the
 * same bytes after, so the cache prefix holds; a reload reads it again.
 *
 * No hook here is tool-scoped, so Code Mode changes nothing. A failure never
 * blocks a prompt: it leaves a receipt in /modpack.
 */
export function installDecisionMemory(on: On, settings: Enabled<'decision_memory'>, fellBack: (note: string) => void, ctx: FeatureContext): void {
  const load: Load = {
    settings,
    fellBack,
    outbound: ctx.outbound,
    note: () => {},
    reading: null,
    section: null,
    fixed: null,
    line: Promise.resolve(),
    waiting: 0,
    consolidating: false,
    halted: null,
  }

  // validate takes one unmatched prompt.submit hook per module, and Loop guard holds it.
  on('prompt.submit', { origin: { kind: PEOPLE } }, async ($, e, next) => {
    const entered = await next(e)
    if (entered.drop === undefined && e.command === undefined && e.isMeta !== true && worthReading(entered.text, settings.minPromptLength)) {
      observe($, load, entered.text)
    }
    return entered
  }).catch(($, e, next) => next(e))

  // validate takes one unmatched prompt.compose hook per module, and Model tuning holds it: this one matches every model.
  on('prompt.compose', { model: /^/ }, async ($, e, next) => {
    const composed = await next(e)
    const text = await fixedSection($, load)
    return text === null ? composed : { sections: [...composed.sections, { id: SECTION_ID, text, scope: 'session' }] }
  }).catch(($, e, next) => next(e))

  on('command.run', { command: COMMAND }, async ($, e) => ({ text: await decisions($, load, e.args), isTextDisplayOnly: true })).catch(() => ({
    text: 'Decision memory could not answer.',
    isTextDisplayOnly: true,
  }))

  current = load
}

/**
 * Registers /decisions, reads the record for the prompt section and sets
 * this load's /modpack line, then checks every minute whether a
 * consolidation is due. It awaits no model call: one that is due runs on its
 * own.
 */
export async function startDecisionMemory(
  $: EngineInterface,
  settings: Enabled<'decision_memory'>,
  fellBack: (note: string) => void,
  note: (text: string) => void,
): Promise<void> {
  const load = current
  if (load === null) return
  load.note = note
  const { command } = await $.command.register({
    name: COMMAND,
    description: 'List the decisions Decision memory keeps for this project, or delete one.',
    argumentHint: '[delete <id>]',
  })
  if (command !== COMMAND) fellBack('/decisions registered as /' + command + ', so no hook answers it')
  await readSection($, load)
  $.session.waitUntil(consolidateIfDue($, load), { label: LABEL })
  $.clock.every(TICK_MS, () => {
    void consolidateIfDue($, load)
  })
}

/** The record as this load first read it, for the prompt section: read once, by session start or the first compose. */
function readSection($: EngineInterface, load: Load): Promise<Section | null> {
  load.reading ??= sectionOf($, load)
  return load.reading
}

async function sectionOf($: EngineInterface, load: Load): Promise<Section | null> {
  try {
    const stored = readMemory(await $.store.get(storeKey(await $.session.root())))
    if (stored.kind === 'unreadable') {
      load.fellBack('the decisions kept for this project cannot be read, so the prompt holds none and none are saved: ' + stored.reason)
      return null
    }
    load.section = sectionText(stored.memory.decisions, load.settings.injectionTokenLimit)
    load.note(standingLine(stored.memory, load.section))
    return load.section
  } catch (error) {
    load.fellBack("the kept decisions could not be read, so this session's prompt holds none: " + oneLine(error))
    return null
  }
}

/**
 * The section's text for every compose of this load: redacted once, at the
 * first compose, after Secret masking's start has given the gate its masker.
 * A gate that refuses leaves the section out for the whole load, so the
 * prompt never changes mid-session and never sends what the gate refused.
 */
function fixedSection($: EngineInterface, load: Load): Promise<string | null> {
  load.fixed ??= readSection($, load).then((section) => {
    if (section === null) return null
    try {
      return load.outbound.redact(section.text)
    } catch (error) {
      load.fellBack("the kept decisions were left out of this session's prompt: " + oneLine(error))
      return null
    }
  })
  return load.fixed
}

/**
 * Queues the prompt's extraction behind the ones before it, then checks
 * whether a consolidation is due, off the line, so a long one holds no
 * extraction. A headless run waits for both at its exit.
 */
function observe($: EngineInterface, load: Load, prompt: string): void {
  if (load.waiting >= MAX_WAITING) {
    load.fellBack('a prompt was not read for decisions, because ' + MAX_WAITING + ' were already waiting')
    return
  }
  load.waiting += 1
  // The referents are read as the prompt enters, so a prompt queued behind a slow extraction never takes later turns as its context.
  const context = contextRows($, load.outbound)
  const work = load.line
    .then(() => extract($, load, prompt, context))
    .finally(() => {
      load.waiting -= 1
    })
  load.line = work
  $.session.waitUntil(
    work.then(() => consolidateIfDue($, load)),
    { label: LABEL },
  )
}

/**
 * Sends the prompt through the outbound gate to the extraction model, with
 * the last words before it, read as it entered, as referents, and queues the
 * deltas it admits:
 * each one's evidence must be an exact substring of the prompt the model saw.
 * It never rejects.
 */
async function extract($: EngineInterface, load: Load, prompt: string, context: Promise<readonly Row[]>): Promise<void> {
  if (load.halted !== null) return
  try {
    const sent = load.outbound.redact(prompt)
    const [root, session, rows] = await Promise.all([$.session.root(), $.session.id(), context])
    const reply = await complete($, load, {
      model: load.settings.extractModel,
      system: EXTRACT_SYSTEM,
      prompt: extractionInput(sent, rows),
      schema: EXTRACT_SCHEMA,
      maxTokens: 2048,
      effort: 'low',
      timeoutMs: EXTRACT_MS,
    })
    if (reply.kind === 'failed') {
      load.fellBack('a prompt was not read for decisions: ' + reply.reason)
      return
    }
    const { deltas } = admitDeltas(reply.text, sent, { session, at: await $.clock.now(), newId })
    if (deltas.length === 0) return
    const updated = await updateMemory(storeOf($), storeKey(root), (memory) => {
      const queued = appendDeltas(memory, deltas)
      return { kind: 'write', memory: queued.memory, result: queued }
    })
    if (updated.kind !== 'done') {
      load.fellBack('the decisions of a prompt were not saved: ' + missed(updated))
      return
    }
    if (updated.result.dropped > 0) load.fellBack('the queue was full, so its oldest deltas were dropped')
    load.note(standingLine(updated.result.memory, load.section))
  } catch (error) {
    load.fellBack('a prompt was not read for decisions: ' + oneLine(error))
  }
}

/** The newest rows before the prompt, through the outbound gate; none when they cannot be read. */
async function contextRows($: EngineInterface, outbound: Outbound): Promise<readonly Row[]> {
  try {
    const rows = await $.session.messages({ last: CONTEXT_ROWS })
    if (!Array.isArray(rows)) return []
    return rows.filter((row) => row.text !== '').map((row) => ({ role: row.role, text: outbound.redact(row.text) }))
  } catch {
    return []
  }
}

/** Runs a consolidation when one is due and this load runs none. It never rejects. */
async function consolidateIfDue($: EngineInterface, load: Load): Promise<void> {
  if (load.consolidating || load.halted !== null) return
  load.consolidating = true
  try {
    await consolidate($, load)
  } catch (error) {
    load.fellBack('a consolidation failed: ' + oneLine(error))
  } finally {
    load.consolidating = false
  }
}

/**
 * Claims the window, so no other session consolidates the same queue, then
 * asks the model for the whole new list and applies it while the list it
 * started from still stands. A refused or failed reply counts as a failure,
 * which makes the next window wait longer.
 */
async function consolidate($: EngineInterface, load: Load): Promise<void> {
  const minutes = load.settings.consolidateMinutes
  const [root, now] = await Promise.all([$.session.root(), $.clock.now()])
  const key = storeKey(root)
  const store = storeOf($)
  const claimed = await updateMemory<Memory | null>(store, key, (memory) =>
    isDue(memory, minutes, now) ? { kind: 'write', memory: claim(memory, now), result: memory } : { kind: 'keep', result: null },
  )
  if (claimed.kind !== 'done') {
    load.fellBack('a consolidation did not start: ' + missed(claimed))
    return
  }
  const basis = claimed.result
  if (basis === null) return
  let input: string
  try {
    input = load.outbound.redact(consolidationInput(basis, await projectDocs($, root)))
  } catch (error) {
    load.fellBack('a consolidation was skipped: ' + oneLine(error))
    return
  }
  const reply = await complete($, load, {
    model: load.settings.extractModel,
    system: CONSOLIDATE_SYSTEM,
    prompt: input,
    schema: CONSOLIDATE_SCHEMA,
    maxTokens: 16_384,
    effort: 'medium',
    timeoutMs: CONSOLIDATE_MS,
  })
  const outcome = reply.kind === 'text' ? readConsolidation(reply.text, basis.decisions) : { kind: 'refused' as const, reason: reply.reason }
  const at = await $.clock.now()
  if (outcome.kind === 'refused') {
    load.fellBack('a consolidation failed: ' + outcome.reason)
    await updateMemory(store, key, (memory) => ({ kind: 'write', memory: withFailure(memory, at, outcome.reason), result: null }))
    return
  }
  const consumed = new Set(basis.queue.map((delta) => delta.id))
  const applied = await updateMemory(store, key, (memory) => {
    const change = applyConsolidation(memory, basis.decisions, outcome.decisions, consumed)
    return change.kind === 'write' ? { ...change, result: change.memory } : { kind: 'keep', result: null }
  })
  if (applied.kind !== 'done') {
    load.fellBack('a consolidation was not saved: ' + missed(applied))
    return
  }
  if (applied.result !== null) load.note(standingLine(applied.result, load.section))
}

/** The project's AGENTS.md and CLAUDE.md, which the consolidation leaves out of memory; a file that cannot be read counts as empty. */
async function projectDocs($: EngineInterface, root: string): Promise<string> {
  const blocks: string[] = []
  for (const name of ['AGENTS.md', 'CLAUDE.md']) {
    const text = await $.fs.read(root + '/' + name).catch(() => '')
    if (text.trim() !== '') blocks.push('--- ' + name + ' ---\n' + text.trim())
  }
  const docs = blocks.join('\n\n')
  return docs.length <= MAX_DOCS ? docs : docs.slice(0, MAX_DOCS - 1).trimEnd() + '…'
}

/** /decisions: the list with ids, or a delete by id. Store failures come back as the answer. */
async function decisions($: EngineInterface, load: Load, args: string): Promise<string> {
  const command = readCommand(args)
  try {
    const root = await $.session.root()
    const key = storeKey(root)
    switch (command.kind) {
      case 'usage':
        return USAGE
      case 'list': {
        const [value, now] = await Promise.all([$.store.get(key), $.clock.now()])
        const stored = readMemory(value)
        if (stored.kind === 'unreadable') return 'The decisions kept for ' + root + ' cannot be read: ' + stored.reason + '. Decision memory leaves them as they are.'
        return listing(root, stored.memory, load.settings.consolidateMinutes, now)
      }
      case 'delete': {
        const updated = await updateMemory(storeOf($), key, (memory) => {
          const change = deleteDecision(memory, command.id)
          return change.kind === 'write' ? { ...change, result: { found: change.result, memory: change.memory } } : { kind: 'keep', result: { found: change.result, memory } }
        })
        if (updated.kind !== 'done') return 'Nothing was deleted: ' + missed(updated) + '.'
        const { found, memory } = updated.result
        switch (found.kind) {
          case 'deleted':
            load.note(standingLine(memory, load.section))
            return 'Deleted ' + decisionId(found.decision.statement) + ': ' + found.decision.statement + "\nThis session's prompt keeps the decisions it started with; new sessions start without this one."
          case 'missing':
            return 'No decision has the id ' + command.id + '. ' + USAGE
          case 'ambiguous':
            return found.count + ' decisions share the id ' + command.id + ', so none was deleted.'
          default: {
            const unknown: never = found
            return unknown
          }
        }
      }
      default: {
        const unknown: never = command
        return unknown
      }
    }
  } catch (error) {
    return 'Decision memory could not read its store: ' + oneLine(error)
  }
}

/** $.store for the record's compare-and-set writes. */
function storeOf($: EngineInterface): VersionedStore {
  return {
    get: (key) => $.store.get(key, { isVersioned: true }),
    set: async (key, value, ifVersion) => (await $.store.set(key, value, { ifVersion })).isSet,
  }
}

/** Why a write to the record did not land. */
function missed(updated: Exclude<Updated<unknown>, { readonly kind: 'done' }>): string {
  switch (updated.kind) {
    case 'unreadable':
      return 'the kept decisions cannot be read, and are left as they are: ' + updated.reason
    case 'contended':
      return 'other sessions kept changing the record'
    default: {
      const unknown: never = updated
      return unknown
    }
  }
}

/**
 * One model call: its text, or why there is none. Claude Code 2.1.337
 * answered every plugin model call with HTTP 429 while
 * CLAUDE_CODE_ATTRIBUTION_HEADER was 0, which a person's settings can set.
 * So a 429 under that setting stops this load's model calls, with a receipt
 * that names it: the feature reports unavailable and makes no call.
 */
async function complete(
  $: EngineInterface,
  load: Load,
  request: ModelCompleteRequest,
): Promise<{ readonly kind: 'text'; readonly text: string } | { readonly kind: 'failed'; readonly reason: string }> {
  if (load.halted !== null) return { kind: 'failed', reason: load.halted }
  const reply = await $.model.complete(request)
  if (reply.isAnswered) return { kind: 'text', text: reply.text }
  if (reply.reason === 'api-error' && reply.status === 429) {
    const header = await $.env.get('CLAUDE_CODE_ATTRIBUTION_HEADER').catch(() => undefined)
    if (header === '0') {
      load.halted = 'Claude Code answered HTTP 429 while CLAUDE_CODE_ATTRIBUTION_HEADER is 0, so Decision memory makes no more model calls until it reloads'
      load.fellBack(load.halted)
    }
  }
  return { kind: 'failed', reason: unanswered(reply) }
}

/** Why a model call gave no text. */
function unanswered(reply: Exclude<ModelCompleteResult, { readonly isAnswered: true }>): string {
  switch (reply.reason) {
    case 'api-error':
      return 'the model call failed (' + reply.error + (reply.status === null ? '' : ', HTTP ' + reply.status) + ')'
    case 'empty-reply':
      return 'the model gave no text'
    case 'aborted':
      return 'the model call ran out of time'
    default: {
      const unknown: never = reply
      return unknown
    }
  }
}

/** A delta's id: 16 random hex digits. */
function newId(): string {
  return Array.from(crypto.getRandomValues(new Uint8Array(8)), (byte) => byte.toString(16).padStart(2, '0')).join('')
}
