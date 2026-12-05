import * as v from '../vendor/valibot/index.mjs'

// Decision memory, ported from omp's sharpshooter (@oh-my-pi/pi-coding-agent 19.4.3, MIT,
// commit cadb3e7; see NOTICE): src/sharpshooter and its prompts in src/prompts/memories.
// A prompt yields decision deltas, which wait in a queue until a consolidation
// folds them into the project's decision list.
// The list and the queue live in one $.store record per project, not in files.

/** Where a decision belongs; one home each, as omp's three memory files. */
export const AREAS = ['architecture', 'product', 'style'] as const
export type Area = (typeof AREAS)[number]

const KINDS = ['architecture_decision', 'product_decision', 'style_decision', 'constraint', 'rejected_approach', 'correction'] as const
export type Kind = (typeof KINDS)[number]
const SOURCES = ['explicit_user', 'contextual_resolution'] as const
export type Source = (typeof SOURCES)[number]

/** Friction hints: consolidation admits a decision only when its lineage shows friction. */
export type Friction = { readonly corrective: boolean; readonly regression: boolean; readonly subtle: boolean }

/** One extracted decision delta, waiting for consolidation. Its texts passed the outbound gate before the model saw them. */
export type Delta = {
  readonly id: string
  readonly kind: Kind
  readonly statement: string
  readonly rejectedAlternative: string | null
  readonly rationale: string | null
  readonly source: Source
  /** An exact substring of the prompt as the extraction model saw it. */
  readonly evidence: string
  readonly friction: Friction
  readonly session: string
  readonly at: number
}

/** One kept decision. Its id is its statement's hash (decisionId). */
export type Decision = { readonly area: Area; readonly topic: string; readonly statement: string }

/** The failed consolidations since the last one that landed. */
export type Failure = { readonly at: number; readonly count: number; readonly message: string }

/**
 * One project's record in $.store. consolidatedAt is when the last
 * consolidation was claimed: a claim opens the next window for every session.
 */
export type Memory = {
  readonly version: 1
  readonly decisions: readonly Decision[]
  readonly queue: readonly Delta[]
  readonly consolidatedAt: number
  readonly failure: Failure | null
}

/** The most decisions kept: omp's 120-line ceiling per file, for one list. */
export const MAX_DECISIONS = 120
/** The most deltas waiting; the oldest go first past it. */
export const MAX_QUEUE = 64
/** The longest statement, rationale, rejected alternative or evidence kept, in characters. */
export const MAX_TEXT = 500
const MAX_TOPIC = 80
const MAX_SESSION = 128
const MIN_PROMPT_FLOOR = 2
const MINUTE = 60_000
const MAX_BACKOFF = 6 * 60 * MINUTE

/** The project's key in the plugin's $.store, which every project and session shares. */
export function storeKey(root: string): string {
  return 'decision-memory:' + root
}

export const EMPTY: Memory = { version: 1, decisions: [], queue: [], consolidatedAt: 0, failure: null }

// Trust boundary: the record is read across versions and sessions, and a person can edit
// the store file. Each stored form carries its version; a new form adds its schema here,
// with a transform from the one before, so every older record migrates by parse.
const Text = v.pipe(v.string(), v.maxLength(MAX_TEXT))
const Line = v.pipe(v.string(), v.minLength(1), v.maxLength(MAX_TEXT))
const Time = v.pipe(v.number(), v.integer(), v.minValue(0))
const FrictionSchema = v.object({ corrective: v.boolean(), regression: v.boolean(), subtle: v.boolean() })
const DecisionSchema = v.object({ area: v.picklist(AREAS), topic: v.pipe(v.string(), v.maxLength(MAX_TOPIC)), statement: Line })
const DeltaSchema = v.object({
  id: v.pipe(v.string(), v.regex(/^[0-9a-f]{16}$/)),
  kind: v.picklist(KINDS),
  statement: Line,
  rejectedAlternative: v.nullable(Text),
  rationale: v.nullable(Text),
  source: v.picklist(SOURCES),
  evidence: Line,
  friction: FrictionSchema,
  session: v.pipe(v.string(), v.maxLength(MAX_SESSION)),
  at: Time,
})
const MemoryV1 = v.object({
  version: v.literal(1),
  decisions: v.pipe(v.array(DecisionSchema), v.maxLength(MAX_DECISIONS)),
  queue: v.pipe(v.array(DeltaSchema), v.maxLength(MAX_QUEUE)),
  consolidatedAt: Time,
  failure: v.nullable(v.object({ at: Time, count: v.pipe(v.number(), v.integer(), v.minValue(1)), message: Text })),
})
const Stored = v.variant('version', [MemoryV1])
const Versioned = v.object({ version: v.number() })

/** A stored value as this version reads it: none is EMPTY; one it cannot read is never written over. */
export type StoredMemory = { readonly kind: 'read'; readonly memory: Memory } | { readonly kind: 'unreadable'; readonly reason: string }

export function readMemory(value: unknown): StoredMemory {
  if (value === undefined) return { kind: 'read', memory: EMPTY }
  const parsed = v.safeParse(Stored, value)
  if (parsed.success) return { kind: 'read', memory: parsed.output }
  const tagged = v.safeParse(Versioned, value)
  if (tagged.success && tagged.output.version > EMPTY.version) {
    return { kind: 'unreadable', reason: 'a newer cc-modpack saved them (form ' + tagged.output.version + ')' }
  }
  const issue = parsed.issues[0]
  const path = (issue.path ?? []).map((item) => String(item.key)).join('.')
  return { kind: 'unreadable', reason: 'they do not parse' + (path === '' ? '' : ' at ' + path) + ': ' + issue.message }
}

/** $.store as the record's writes need it: a versioned read and a compare-and-set. */
export type VersionedStore = {
  readonly get: (key: string) => Promise<{ readonly value: unknown; readonly version: number }>
  readonly set: (key: string, value: Memory, ifVersion: number) => Promise<boolean>
}

/** What a change makes of the record it read: a new record to write, or none. */
export type Change<T> = { readonly kind: 'write'; readonly memory: Memory; readonly result: T } | { readonly kind: 'keep'; readonly result: T }

export type Updated<T> =
  | { readonly kind: 'done'; readonly result: T }
  | { readonly kind: 'unreadable'; readonly reason: string }
  | { readonly kind: 'contended' }

/** How many times a write is tried while other sessions keep changing the record. */
export const MAX_TRIES = 5

/**
 * Reads the record, applies the change and writes it only while the record
 * still stands at the version read, again on a miss. Sessions share the
 * store, so a version can move between the read and the write. A record this
 * version cannot read is never written over, and neither is a new one that
 * would not read back. The store's own failures reject.
 */
export async function updateMemory<T>(store: VersionedStore, key: string, change: (memory: Memory) => Change<T>): Promise<Updated<T>> {
  for (let tried = 0; tried < MAX_TRIES; tried += 1) {
    const { value, version } = await store.get(key)
    const stored = readMemory(value)
    if (stored.kind === 'unreadable') return stored
    const changed = change(stored.memory)
    if (changed.kind === 'keep') return { kind: 'done', result: changed.result }
    const written = readMemory(changed.memory)
    if (written.kind === 'unreadable') return { kind: 'unreadable', reason: 'the change would not read back: ' + written.reason }
    if (await store.set(key, changed.memory, version)) return { kind: 'done', result: changed.result }
  }
  return { kind: 'contended' }
}

// Extraction.

/** Whether a prompt is long enough to read: its trimmed code points, never fewer than two, and no slash command. */
export function worthReading(text: string, minLength: number): boolean {
  const trimmed = text.trim()
  if (trimmed.startsWith('/')) return false
  return Array.from(trimmed).length >= Math.max(MIN_PROMPT_FLOOR, minLength)
}

/** One transcript row, its text already through the outbound gate. */
export type Row = { readonly role: 'user' | 'assistant'; readonly text: string }

/**
 * The longest start of the text, in whole characters, at most `max` UTF-16
 * code units long: the length Valibot's maxLength counts, so a clipped text
 * fits the stored schema and never ends in half a surrogate pair.
 */
export function clip(text: string, max: number): string {
  if (text.length <= max) return text
  const last = text.charCodeAt(max - 1)
  return text.slice(0, last >= 0xd800 && last <= 0xdbff ? max - 1 : max)
}

function cleanContext(text: string, max: number): string | null {
  const cleaned = text
    .replace(/(\x60\x60\x60|~~~)[\s\S]*?\1/g, '[code omitted]')
    .replace(/\s+/g, ' ')
    .trim()
  return cleaned === '' ? null : clip(cleaned, max)
}

/**
 * The extraction model's input: the prompt, and as referents only the
 * previous user message and the assistant's last words before the prompt.
 * Rows run oldest first; a last user row that is the prompt itself is
 * skipped. Each text has passed the outbound gate before it was cut.
 */
export function extractionInput(prompt: string, rows: readonly Row[]): string {
  const before = [...rows]
  const last = before.at(-1)
  if (last !== undefined && last.role === 'user' && last.text.trim() === prompt.trim()) before.pop()
  let previousHuman: string | null = null
  let assistant: string | null = null
  for (let index = before.length - 1; index >= 0 && (previousHuman === null || assistant === null); index -= 1) {
    const row = before[index]
    if (row === undefined) continue
    if (row.role === 'user' && previousHuman === null) previousHuman = cleanContext(row.text, 400)
    if (row.role === 'assistant' && assistant === null) assistant = cleanContext(row.text, 800)
  }
  const parts: string[] = []
  if (previousHuman !== null) parts.push('<previous-user-message purpose="referent context only, never evidence">\n' + previousHuman + '\n</previous-user-message>')
  if (assistant !== null) parts.push('<assistant-context purpose="referent context only, never evidence">\n' + assistant + '\n</assistant-context>')
  parts.push('<user-prompt>\n' + prompt + '\n</user-prompt>')
  return parts.join('\n')
}

/** The extraction model's system prompt: omp's sharpshooter-extract-system.md, asking for JSON in place of a tool call. */
export const EXTRACT_SYSTEM: string = [
  'You extract durable PROJECT DECISIONS from a single user prompt in a coding-agent session. Your output feeds a queue; a later consolidation pass decides what is worth remembering. You never answer the prompt itself.',
  '',
  'Reply with one JSON object, {"deltas": [...]}, holding every decision delta you can defend. An empty deltas array is a valid and common result: most prompts contain no durable decision.',
  '',
  '## What qualifies as a delta',
  '',
  'A delta is a decision the HUMAN made or explicitly accepted, about this project:',
  '- architecture_decision: runtime/component boundaries, chosen abstractions, protocol or storage direction, explicit "X over Y".',
  '- product_decision: behavior, UX, defaults, naming/terminology, scope (what is in or out of the product).',
  '- style_decision: visual/aesthetic language, presentation conventions, prose/voice rules for project-facing text.',
  '- constraint: a non-negotiable the user stated (privacy, performance envelope, compatibility, deployment).',
  "- rejected_approach: something tried or proposed that the user rejected, with the rejection's reason when given.",
  '- correction: the user corrects behavior that was previously settled ("that\'s not what we agreed", "X is intentional, Y is the bug").',
  '',
  'Short reply turns are decisions too: "opt 2", "go for it", "split + airgap", "no X plz" following an assistant question or option list. Use the assistant context to resolve WHAT was chosen and set source "contextual_resolution". Decisions stated outright in the prompt use source "explicit_user".',
  '',
  '## Evidence rule (hard)',
  '',
  'evidence MUST be an exact, contiguous substring of the current user prompt: copy it byte for byte. The assistant context and the previous user message are referents for interpretation ONLY; they are never evidence, and nothing stated only by the assistant may become a delta.',
  '',
  '## Friction tags',
  '',
  'Tag each delta honestly; consolidation admits decisions by friction, not existence:',
  '- corrective: true when the user is re-stating or correcting something previously settled.',
  '- regression: true when the user reports previously-working behavior broke, drifted, or "regressed".',
  '- subtle: true for a non-obvious invariant a fresh agent would plausibly get wrong from the code alone (cross-component expectations, "A is distinct from B" distinctions, intent the code does not self-describe).',
  '',
  'All three false is valid for a clean first-time decision.',
  '',
  '## Statement rules',
  '',
  '- Timeless and normative: "Status bar uses powerline-style segments", never "the user wants", "currently", "we just fixed".',
  '- No file paths, line numbers, function/type names, commit ids, or issue numbers. Product component vocabulary (composer, status bar, daemon names) is fine.',
  '- No current-task state: a bug being fixed right now is not a decision; a bug report about previously-settled behavior IS a correction with regression true.',
  "- Do not extract global user taste unrelated to this project's decisions (preferred language, general coding philosophy, commit style).",
  '- Do not extract from quoted/pasted material (logs, diffs, docs): only from what the human is saying.',
  '- rejectedAlternative and rationale only when the prompt (or resolved referent) actually states them. Never invent.',
  '- Keep each statement to one line of at most ' + MAX_TEXT + ' characters.',
].join('\n')

/** The JSON schema of the extraction reply, as structured output takes it. */
export const EXTRACT_SCHEMA: Readonly<Record<string, unknown>> = {
  type: 'object',
  properties: {
    deltas: {
      type: 'array',
      items: {
        type: 'object',
        properties: {
          kind: { type: 'string', enum: [...KINDS] },
          statement: { type: 'string' },
          rejectedAlternative: { type: 'string' },
          rationale: { type: 'string' },
          source: { type: 'string', enum: [...SOURCES] },
          evidence: { type: 'string' },
          friction: {
            type: 'object',
            properties: { corrective: { type: 'boolean' }, regression: { type: 'boolean' }, subtle: { type: 'boolean' } },
            required: ['corrective', 'regression', 'subtle'],
            additionalProperties: false,
          },
        },
        required: ['kind', 'statement', 'source', 'evidence', 'friction'],
        additionalProperties: false,
      },
    },
  },
  required: ['deltas'],
  additionalProperties: false,
}

// Trust boundary: model-written JSON. Each delta is admitted or refused alone.
const Optional = v.optional(v.pipe(v.string(), v.trim(), v.maxLength(MAX_TEXT)))
const CandidateDelta = v.object({
  kind: v.picklist(KINDS),
  statement: v.pipe(v.string(), v.trim(), v.minLength(1), v.maxLength(MAX_TEXT)),
  rejectedAlternative: Optional,
  rationale: Optional,
  source: v.picklist(SOURCES),
  evidence: v.pipe(v.string(), v.minLength(1)),
  friction: FrictionSchema,
})
const DeltasReply = v.object({ deltas: v.array(v.unknown()) })

/** A reply's JSON: the whole text, else the span from its first { to its last }; null when neither parses. */
export function replyJson(text: string): unknown {
  for (const candidate of [text, text.slice(text.indexOf('{'), text.lastIndexOf('}') + 1)]) {
    try {
      return JSON.parse(candidate)
    } catch {
      // Try the next reading.
    }
  }
  return null
}

/** The deltas a reply holds that pass, and how many it held that did not. */
export type Admitted = { readonly deltas: readonly Delta[]; readonly refused: number }

/** Who made the deltas, when, and their ids. */
export type Origin = { readonly session: string; readonly at: number; readonly newId: () => string }

/**
 * The deltas of an extraction reply that are well formed and whose evidence
 * is an exact substring of the prompt the model saw (omp's admission gate).
 * Evidence longer than MAX_TEXT UTF-16 code units, the length the stored
 * schema counts, keeps its start in whole characters, still a substring.
 * A reply that is not {"deltas": [...]} admits nothing and counts as one refusal.
 */
export function admitDeltas(reply: string, prompt: string, origin: Origin): Admitted {
  const envelope = v.safeParse(DeltasReply, replyJson(reply))
  if (!envelope.success) return { deltas: [], refused: 1 }
  const deltas: Delta[] = []
  let refused = 0
  for (const candidate of envelope.output.deltas) {
    const parsed = v.safeParse(CandidateDelta, candidate)
    if (!parsed.success || !prompt.includes(parsed.output.evidence)) {
      refused += 1
      continue
    }
    const { kind, statement, rejectedAlternative, rationale, source, evidence, friction } = parsed.output
    deltas.push({
      id: origin.newId(),
      kind,
      statement,
      rejectedAlternative: rejectedAlternative === undefined || rejectedAlternative === '' ? null : rejectedAlternative,
      rationale: rationale === undefined || rationale === '' ? null : rationale,
      source,
      evidence: clip(evidence, MAX_TEXT),
      friction,
      session: origin.session.slice(0, MAX_SESSION),
      at: origin.at,
    })
  }
  return { deltas, refused }
}

/** The record with the deltas queued. Past MAX_QUEUE the oldest leave; dropped counts them. */
export function appendDeltas(memory: Memory, deltas: readonly Delta[]): { readonly memory: Memory; readonly dropped: number } {
  const queue = [...memory.queue, ...deltas]
  const dropped = Math.max(0, queue.length - MAX_QUEUE)
  return { memory: { ...memory, queue: queue.slice(dropped) }, dropped }
}

// Consolidation.

/**
 * When the next consolidation may run: one interval after the last claim, and
 * after failures not before interval x 2^(failures-1) past the last one,
 * held to 1 minute through 6 hours (omp's sharpshooterNextConsolidationAt).
 */
export function nextMergeAt(memory: Memory, minutes: number): number {
  const interval = Math.max(0, minutes) * MINUTE
  const next = memory.consolidatedAt + interval
  const { failure } = memory
  if (failure === null || failure.at < memory.consolidatedAt) return next
  const backoff = Math.min(MAX_BACKOFF, Math.max(MINUTE, interval) * 2 ** (failure.count - 1))
  return Math.max(next, failure.at + backoff)
}

/** Whether a consolidation should run now: deltas wait and the window is open. */
export function isDue(memory: Memory, minutes: number, now: number): boolean {
  return memory.queue.length > 0 && now >= nextMergeAt(memory, minutes)
}

/** The record with the window claimed: no session starts another consolidation for one interval. */
export function claim(memory: Memory, now: number): Memory {
  return { ...memory, consolidatedAt: now }
}

/** The record after a failed consolidation: one more failure, so the next window waits longer. */
export function withFailure(memory: Memory, at: number, message: string): Memory {
  return { ...memory, failure: { at, count: (memory.failure?.count ?? 0) + 1, message: message.slice(0, MAX_TEXT) } }
}

/** The consolidation model's system prompt: omp's sharpshooter-consolidate-system.md, for one list of decisions in place of three files. */
export const CONSOLIDATE_SYSTEM: string = [
  "You are the decision memory consolidator. You maintain one list of project decisions by applying queued decision deltas to the current list. The list is injected into a coding agent's context; every line costs attention, and a wrong line causes wrong behavior.",
  '',
  'Reply with one JSON object, {"decisions": [...]}, holding the COMPLETE final list (a full rewrite, not a patch). Each decision has an area, a short topic and a one-line statement. Never output prose.',
  '',
  '## Admission law: memory is earned by friction, not by decision-existence',
  '',
  'Admit a decision into the list only if its lineage shows at least one of:',
  '1. Regression: behavior that was settled broke or drifted at any point (a single observed regression qualifies).',
  '2. Subtlety: the rule is non-obvious from the code alone: invisible invariants, cross-component expectations, "A is distinct from B" distinctions, look-and-feel intent code does not self-describe.',
  '3. Repetition: two or more corrective touches across sessions, or an explicit reversal whose rejected alternative remains a live temptation.',
  '',
  'A one-shot decision that was implemented and never got wrong again is NOT memory: the code already reflects it, and storing detail from a single exchange is how factually wrong memories are born. When in doubt, leave it out.',
  '',
  '## Concreteness test',
  '',
  'Every decision must be able to change a fresh agent\'s behavior. "Provide configurable, reference-compatible interactions" changes nothing: delete-tier. "Status bar: powerline segments, solid right edge, inward-facing left triangle, no bold, elapsed time of 3 characters at most" changes behavior: keep-tier. Detail ceiling AND floor = what was actually corrected: never embed specifics mentioned only once, never abstract away the specifics that were repeatedly corrected.',
  '',
  '## Single-home rule',
  '',
  'Each decision lives in exactly one area:',
  '- architecture: structural/runtime decisions: component boundaries, chosen abstractions, protocol/storage direction, explicit "X over Y" with reason.',
  '- product: behavior, UX, defaults, scope, naming/terminology, workflow decisions of the product.',
  '- style: visual/aesthetic language, presentation and typography conventions, prose/voice rules.',
  '',
  '## Exclusions (hard)',
  '',
  "- Anything semantically covered by the project's own docs digest: the project documents it; memory must not duplicate it.",
  '- Global user taste that is not a project decision (preferred language, generic engineering philosophy, commit habits).',
  '- Current-task state: bugs in flight, progress, plans, TODOs, "for now".',
  '- File paths, line numbers, function/type names, commit/issue ids. Product component vocabulary is allowed.',
  '',
  '## Update semantics',
  '',
  '- Newest wins: a later delta contradicting an admitted decision replaces it. Record the superseded direction only when the rejected alternative is a live temptation ("X over Y: Y was tried and reverted because Z").',
  '- Merge same-topic deltas across sessions into one decision; repeated touches strengthen admission, not length.',
  '- Preserve still-valid existing decisions word for word; you are curating a living list, not regenerating it from scratch.',
  '- Give same-domain decisions the same short topic, so they group.',
  '- Hard budget: at most ' + MAX_DECISIONS + ' decisions, each statement one line of at most ' + MAX_TEXT + ' characters. Ceilings, not targets: a nearly empty or empty list is an honest, acceptable result.',
  '- Statelessness: every decision a timeless normative statement. Never "the user wants", "currently", "now", "fixed", "regressed", "recently".',
  '',
  'A terse friction marker like "(recurrently regressed)" MAY close a statement where it strengthens the instruction; keep it rare.',
].join('\n')

/** The JSON schema of the consolidation reply. */
export const CONSOLIDATE_SCHEMA: Readonly<Record<string, unknown>> = {
  type: 'object',
  properties: {
    decisions: {
      type: 'array',
      items: {
        type: 'object',
        properties: { area: { type: 'string', enum: [...AREAS] }, topic: { type: 'string' }, statement: { type: 'string' } },
        required: ['area', 'topic', 'statement'],
        additionalProperties: false,
      },
    },
  },
  required: ['decisions'],
  additionalProperties: false,
}

const quote = (text: string): string => JSON.stringify(text)

/** The consolidation model's input: the current list, the project's own docs (to exclude) and the queue per session, oldest first. */
export function consolidationInput(memory: Memory, docs: string): string {
  const current = memory.decisions.map((decision) => '- [' + decision.area + '] (' + decision.topic + ') ' + decision.statement)
  const sessions = new Map<string, Delta[]>()
  for (const delta of [...memory.queue].sort((a, b) => a.at - b.at)) sessions.set(delta.session, [...(sessions.get(delta.session) ?? []), delta])
  const queued = [...sessions].map(([session, deltas]) =>
    [
      '### session ' + session,
      ...deltas.map((delta) => {
        const { corrective, regression, subtle } = delta.friction
        const fields = [
          'kind=' + delta.kind,
          'statement=' + quote(delta.statement),
          'evidence=' + quote(delta.evidence),
          'source=' + delta.source,
          'friction(corrective=' + corrective + ', regression=' + regression + ', subtle=' + subtle + ')',
        ]
        if (delta.rejectedAlternative !== null) fields.push('rejectedAlternative=' + quote(delta.rejectedAlternative))
        if (delta.rationale !== null) fields.push('rationale=' + quote(delta.rationale))
        return '- ' + fields.join('; ')
      }),
    ].join('\n'),
  )
  return [
    '## Current decisions',
    '',
    current.length === 0 ? '(none)' : current.join('\n'),
    '',
    '## Project docs digest (already documented: EXCLUDE anything covered here)',
    '',
    '<project-docs>',
    docs,
    '</project-docs>',
    '',
    '## Queued decision deltas, grouped per session, oldest session first',
    '',
    queued.join('\n\n'),
    '',
    'Apply the queued deltas to the current decisions under the admission law and reply with the complete final list.',
  ].join('\n')
}

const DecisionsReply = v.object({
  decisions: v.pipe(
    v.array(
      v.object({
        area: v.picklist(AREAS),
        topic: v.pipe(v.string(), v.trim(), v.maxLength(MAX_TOPIC)),
        statement: v.pipe(v.string(), v.trim(), v.minLength(1), v.maxLength(MAX_TEXT)),
      }),
    ),
    v.maxLength(MAX_DECISIONS),
  ),
})

// A secret's stand-in: a Secret masking name (secret-masking.lib's NAME_GRAMMAR) or an outbound placeholder.
// A name belongs to one conversation and may stand for another value in the next.
const STAND_IN = /\bCCMP_(?:[A-Z0-9_]+_)?[0-9]+\b|⟦SECRET:/

/** A consolidation reply's list, or why it is refused. */
export type Consolidated = { readonly kind: 'list'; readonly decisions: readonly Decision[] } | { readonly kind: 'refused'; readonly reason: string }

/**
 * The list a consolidation reply holds, each statement once. A decision that
 * holds a secret's stand-in is left out, since every later session would read
 * it. An empty list in place of a non-empty one is refused, as omp refuses to
 * wipe its files.
 */
export function readConsolidation(reply: string, current: readonly Decision[]): Consolidated {
  const parsed = v.safeParse(DecisionsReply, replyJson(reply))
  if (!parsed.success) return { kind: 'refused', reason: 'the reply is not a list of at most ' + MAX_DECISIONS + ' decisions: ' + parsed.issues[0].message }
  const seen = new Set<string>()
  const decisions: Decision[] = []
  for (const decision of parsed.output.decisions) {
    if (seen.has(decision.statement) || STAND_IN.test(decision.topic + ' ' + decision.statement)) continue
    seen.add(decision.statement)
    decisions.push(decision)
  }
  if (decisions.length === 0 && current.length > 0) return { kind: 'refused', reason: 'the reply would wipe every decision' }
  return { kind: 'list', decisions }
}

function sameDecisions(a: readonly Decision[], b: readonly Decision[]): boolean {
  return (
    a.length === b.length &&
    a.every((decision, index) => {
      const other = b[index]
      return other !== undefined && other.area === decision.area && other.topic === decision.topic && other.statement === decision.statement
    })
  )
}

/**
 * Applies a consolidation to the record as it stands now. The list was
 * worked out from basis; if the record's list changed since (a /decisions
 * delete, another session's consolidation), the result is dropped and its
 * deltas wait for the next window, so a deleted decision never comes back.
 * Otherwise the list is replaced and the consumed deltas leave the queue;
 * deltas queued since stay.
 */
export function applyConsolidation(
  memory: Memory,
  basis: readonly Decision[],
  decisions: readonly Decision[],
  consumed: ReadonlySet<string>,
): Change<'applied' | 'superseded'> {
  if (!sameDecisions(memory.decisions, basis)) return { kind: 'keep', result: 'superseded' }
  return {
    kind: 'write',
    memory: { ...memory, decisions, queue: memory.queue.filter((delta) => !consumed.has(delta.id)), failure: null },
    result: 'applied',
  }
}

// The session's prompt, and /decisions.

/** A decision's id: six hex digits of the FNV-1a hash of its statement, so it holds while the statement does. */
export function decisionId(statement: string): string {
  let hash = 0x811c9dc5
  for (let index = 0; index < statement.length; index += 1) {
    hash ^= statement.charCodeAt(index)
    hash = Math.imul(hash, 0x01000193) >>> 0
  }
  return hash.toString(16).padStart(8, '0').slice(0, 6)
}

const TITLES: { readonly [A in Area]: string } = { architecture: 'Architecture', product: 'Product', style: 'Style' }

/** The decisions in area order, then topic order, keeping the list's order within a topic. */
function ordered(decisions: readonly Decision[]): readonly Decision[] {
  return AREAS.flatMap((area) =>
    decisions
      .map((decision, index) => ({ decision, index }))
      .filter(({ decision }) => decision.area === area)
      .sort((a, b) => a.decision.topic.localeCompare(b.decision.topic) || a.index - b.index)
      .map(({ decision }) => decision),
  )
}

const bullet = (decision: Decision): string => (decision.topic === '' ? '' : decision.topic + ': ') + decision.statement

/** The section for a session's prompt, how many decisions it shows, and how many the token limit left out. */
export type Section = { readonly text: string; readonly shown: number; readonly left: number }

/**
 * The prompt section: the decisions under their areas, whole bullets only,
 * within the token limit at four characters a token (omp's estimate); null
 * when no decision fits.
 */
export function sectionText(decisions: readonly Decision[], tokenLimit: number): Section | null {
  const budget = tokenLimit * 4
  const lines = [
    '## Project decisions',
    '',
    'These decisions were made in earlier sessions of this project and earned their place by friction. Follow them unless the person overrides one.',
  ]
  let length = lines.join('\n').length
  let area: Area | null = null
  let shown = 0
  for (const decision of ordered(decisions)) {
    const added = (decision.area === area ? [] : ['', '### ' + TITLES[decision.area]]).concat('- ' + bullet(decision))
    const cost = added.join('\n').length + 1
    if (length + cost > budget) break
    lines.push(...added)
    length += cost
    area = decision.area
    shown += 1
  }
  return shown === 0 ? null : { text: lines.join('\n'), shown, left: decisions.length - shown }
}

/** What /decisions was asked: the list, a delete by id, or a line it cannot read. */
export type Command = { readonly kind: 'list' } | { readonly kind: 'delete'; readonly id: string } | { readonly kind: 'usage' }

export function readCommand(args: string): Command {
  const words = args
    .trim()
    .split(/\s+/)
    .filter((word) => word !== '')
  const [verb, id] = words
  if (verb === undefined) return { kind: 'list' }
  if (words.length === 2 && verb === 'delete' && id !== undefined && /^[0-9a-f]{6}$/i.test(id)) return { kind: 'delete', id: id.toLowerCase() }
  return { kind: 'usage' }
}

export const USAGE = '/decisions lists the decisions kept for this project; /decisions delete <id> forgets one.'

/** What a delete by id found. */
export type Deleted =
  | { readonly kind: 'deleted'; readonly decision: Decision }
  | { readonly kind: 'missing' }
  | { readonly kind: 'ambiguous'; readonly count: number }

/** The record without the decision of that id; an id no decision or several decisions have changes nothing. */
export function deleteDecision(memory: Memory, id: string): Change<Deleted> {
  const matches = memory.decisions.filter((decision) => decisionId(decision.statement) === id)
  const [decision] = matches
  if (decision === undefined) return { kind: 'keep', result: { kind: 'missing' } }
  if (matches.length > 1) return { kind: 'keep', result: { kind: 'ambiguous', count: matches.length } }
  return { kind: 'write', memory: { ...memory, decisions: memory.decisions.filter((other) => other !== decision) }, result: { kind: 'deleted', decision } }
}

const plural = (count: number, one: string, many: string): string => count + ' ' + (count === 1 ? one : many)

/** The /modpack line: what is kept, what waits, and what this session's prompt holds. */
export function standingLine(memory: Memory, section: Section | null): string {
  const kept = plural(memory.decisions.length, 'decision', 'decisions') + ' kept, ' + memory.queue.length + ' waiting'
  if (section === null) return kept + "; none in this session's prompt"
  return kept + '; ' + section.shown + " in this session's prompt" + (section.left > 0 ? ', ' + section.left + ' past the token limit' : '')
}

/** The /decisions listing: each decision with its id under its area, what waits, and the last failure. */
export function listing(project: string, memory: Memory, minutes: number, now: number): string {
  const lines = ['Decision memory for ' + project]
  if (memory.decisions.length === 0) lines.push('', 'No decisions are kept yet.')
  let area: Area | null = null
  for (const decision of ordered(memory.decisions)) {
    if (decision.area !== area) lines.push('', TITLES[decision.area])
    area = decision.area
    lines.push('  ' + decisionId(decision.statement) + '  ' + bullet(decision))
  }
  lines.push('')
  if (memory.queue.length > 0) {
    const wait = Math.ceil((nextMergeAt(memory, minutes) - now) / MINUTE)
    lines.push(plural(memory.queue.length, 'delta waits', 'deltas wait') + ' to be merged, ' + (wait <= 0 ? 'at the next check' : 'in about ' + plural(wait, 'minute', 'minutes')) + '.')
  }
  if (memory.failure !== null) {
    const { count, message } = memory.failure
    lines.push((count === 1 ? 'The last merge failed: ' : 'The last ' + count + ' merges failed: ') + message)
  }
  lines.push("This session's prompt keeps the decisions it started with. " + USAGE)
  return lines.join('\n')
}
