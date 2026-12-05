// Loop guard's behaviour follows dalgona's loop guard rule (docs/dal/spec/approvals.md),
// reimplemented from the document; no dalgona code is copied.

/** The most agents (the main loop and each subagent) whose streaks are kept; the one seen longest ago goes first. */
export const MAX_AGENTS = 32
/** The most distinct calls counted per agent; the one counted longest ago goes first. */
export const MAX_KEYS = 32

// What a tool.call input carries beside the tool's own arguments.
const ENVELOPE: ReadonlySet<string> = new Set(['tool', 'tool_use_id', 'agentId', 'requestMeta'])
// Fields that only label a call for the person, by each tool's own schema. A model
// numbers its retries there ("call 2 of 6", seen live), so they never split a call.
const LABELS: ReadonlyMap<string, string> = new Map([
  ['Agent', 'description'],
  ['Bash', 'description'],
  ['Monitor', 'description'],
  ['Workflow', 'description'],
])

/**
 * The most objects and arrays canonical nests, the outermost counted. Tool
 * schemas nest a few levels. In the test runner of 2.1.337 the recursion
 * overflowed the stack near 13,000 levels. So the limit stops a deep input
 * long before the stack runs out, and the hook lets that call run unguarded.
 */
export const MAX_DEPTH = 256

/** canonical's refusal of a value nested deeper than MAX_DEPTH. */
export class TooDeep extends Error {
  override readonly name: string = 'TooDeep'

  constructor() {
    super('nested deeper than ' + MAX_DEPTH + ' objects and arrays')
  }
}

/**
 * JSON text with object keys sorted by UTF-16 code units (RFC 8785's order), so key order never splits one call in two.
 * Throws TooDeep for a value nested deeper than MAX_DEPTH.
 */
export function canonical(value: unknown): string {
  return canonicalAt(value, 0)
}

// `outer`: how many objects and arrays hold `value`.
function canonicalAt(value: unknown, outer: number): string {
  if (typeof value !== 'object' || value === null) return JSON.stringify(value) ?? 'null'
  if (outer >= MAX_DEPTH) throw new TooDeep()
  if (Array.isArray(value)) {
    const items: readonly unknown[] = value
    return '[' + items.map((item) => canonicalAt(item, outer + 1)).join(',') + ']'
  }
  const entries: [string, unknown][] = Object.entries(value)
  const fields = entries
    .filter(([, item]) => item !== undefined)
    .sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0))
    .map(([key, item]) => JSON.stringify(key) + ':' + canonicalAt(item, outer + 1))
  return '{' + fields.join(',') + '}'
}

/**
 * A 53-bit fingerprint of a text (cyrb53, public domain), so a counted call
 * costs a few bytes however large its input is.
 */
function fingerprint(text: string): string {
  let h1 = 0xdeadbeef
  let h2 = 0x41c6ce57
  for (let i = 0; i < text.length; i += 1) {
    const code = text.charCodeAt(i)
    h1 = Math.imul(h1 ^ code, 2654435761)
    h2 = Math.imul(h2 ^ code, 1597334677)
  }
  h1 = Math.imul(h1 ^ (h1 >>> 16), 2246822507) ^ Math.imul(h2 ^ (h2 >>> 13), 3266489909)
  h2 = Math.imul(h2 ^ (h2 >>> 16), 2246822507) ^ Math.imul(h1 ^ (h1 >>> 13), 3266489909)
  return (4294967296 * (2097151 & h2) + (h1 >>> 0)).toString(36)
}

/**
 * One call's key: the tool and its arguments in canonical form, less the envelope (the call's id, its loop) and the tool's label.
 * Throws TooDeep when the input, itself counted, nests deeper than MAX_DEPTH.
 */
export function callKey(tool: string, input: object): string {
  const label = LABELS.get(tool)
  const args: Record<string, unknown> = {}
  for (const [key, value] of Object.entries(input)) if (!ENVELOPE.has(key) && key !== label) args[key] = value
  return fingerprint(tool + '\n' + canonical(args))
}

/** What the model reads for a refused call: the tool and the count, never the input. */
export function refusal(tool: string, limit: number): string {
  return 'Refused by the loop guard: this exact ' + tool + ' call already ran ' + limit + ' times in a row. Change your approach instead of repeating it.'
}

/**
 * Counts identical tool calls per agent (`undefined` is the main loop).
 *
 * A call's count is the number of its agent's admitted calls with its key
 * since the last prompt and since that agent's last successful call with
 * another key. A call runs while that count is below the limit. A refused
 * call counts nothing, so it keeps the streak. A failed call resets nothing.
 *
 * Dropping an agent or a key past the caps only lets calls run.
 */
export class LoopGuard {
  readonly #limit: number
  // Each agent's counts by key. Both maps keep the least recently used entry first.
  readonly #agents = new Map<string | undefined, Map<string, number>>()

  constructor(limit: number) {
    this.#limit = limit
  }

  /** Counts the call and answers true, or answers false when its agent already ran it `limit` times. It counts as the call starts, so parallel identical calls count too. */
  admit(agent: string | undefined, key: string): boolean {
    const counts = this.#agents.get(agent) ?? new Map<string, number>()
    this.#agents.delete(agent)
    this.#agents.set(agent, counts)
    const oldestAgent = this.#agents.keys().next()
    if (this.#agents.size > MAX_AGENTS && oldestAgent.done !== true) this.#agents.delete(oldestAgent.value)

    const count = counts.get(key) ?? 0
    const isAdmitted = count < this.#limit
    counts.delete(key)
    counts.set(key, isAdmitted ? count + 1 : count)
    const oldestKey = counts.keys().next()
    if (counts.size > MAX_KEYS && oldestKey.done !== true) counts.delete(oldestKey.value)
    return isAdmitted
  }

  /** An admitted call succeeded: its agent's other keys start again from zero. */
  succeeded(agent: string | undefined, key: string): void {
    const counts = this.#agents.get(agent)
    if (counts === undefined) return
    const count = counts.get(key)
    counts.clear()
    // A reset while the call ran already dropped its count; it stays dropped.
    if (count !== undefined) counts.set(key, count)
  }

  /** A prompt entered: every agent starts again. */
  reset(): void {
    this.#agents.clear()
  }
}
