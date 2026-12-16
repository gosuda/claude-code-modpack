import type { ModelCompleteInput, ModelCompleteResult, On, PromptComposeSection, SessionMessage } from 'claude-code'
import { expect, mock, test, type Engine } from 'claude-code/testing'
import {
  CONSOLIDATE_SCHEMA,
  CONSOLIDATE_SYSTEM,
  EMPTY,
  EXTRACT_SCHEMA,
  EXTRACT_SYSTEM,
  MAX_DECISIONS,
  MAX_QUEUE,
  MAX_TEXT,
  USAGE,
  admitDeltas,
  appendDeltas,
  applyConsolidation,
  claim,
  clip,
  decisionId,
  deleteDecision,
  extractionInput,
  isDue,
  nextMergeAt,
  readCommand,
  readConsolidation,
  readMemory,
  sectionText,
  storeKey,
  updateMemory,
  withFailure,
  worthReading,
  type Decision,
  type Delta,
  type Memory,
  type VersionedStore,
} from '../hooks/features/decision-memory.lib'

const MINUTE = 60_000
const T0 = 1_800_000_000_000
const ROOT = '/proj'
const KEY = storeKey(ROOT)

function generator(seed: number): () => number {
  let state = seed >>> 0
  return () => {
    state = (state + 0x6d2b79f5) >>> 0
    let t = state
    t = Math.imul(t ^ (t >>> 15), t | 1)
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61)
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296
  }
}

const hex16 = (n: number): string => n.toString(16).padStart(16, '0')

function delta(n: number, fields: Partial<Delta> = {}): Delta {
  return {
    id: hex16(n),
    kind: 'architecture_decision',
    statement: 'Statement ' + n,
    rejectedAlternative: null,
    rationale: null,
    source: 'explicit_user',
    evidence: 'evidence ' + n,
    friction: { corrective: false, regression: false, subtle: true },
    session: 'session-1',
    at: T0 + n,
    ...fields,
  }
}

const decision = (statement: string, area: Decision['area'] = 'architecture', topic = 'cache'): Decision => ({ area, topic, statement })
const memoryOf = (fields: Partial<Memory>): Memory => ({ ...EMPTY, ...fields })

// The record.

test('readMemory: nothing stored reads as empty, a record reads as itself, a newer or broken one is unreadable', () => {
  expect(readMemory(undefined)).toEqual({ kind: 'read', memory: EMPTY })
  const memory = memoryOf({ decisions: [decision('The cache uses SQLite.')], queue: [delta(1)], consolidatedAt: T0, failure: { at: T0, count: 2, message: 'no' } })
  expect(readMemory(JSON.parse(JSON.stringify(memory)))).toEqual({ kind: 'read', memory })
  expect(readMemory({ ...memory, version: 2, extra: true })).toEqual({ kind: 'unreadable', reason: 'a newer cc-modpack saved them (form 2)' })
  const broken = readMemory({ ...memory, queue: [{ ...delta(1), id: 'nope' }] })
  expect(broken.kind).toBe('unreadable')
  expect(broken.kind === 'unreadable' ? broken.reason : '').toMatch(/^they do not parse at queue\.0\.id: /)
  expect(readMemory('text').kind).toBe('unreadable')
  expect(readMemory({ ...memory, decisions: Array.from({ length: MAX_DECISIONS + 1 }, (_, n) => decision('d' + n)) }).kind).toBe('unreadable')
})

const AREAS_ALL: readonly Decision['area'][] = ['architecture', 'product', 'style']
const KINDS_ALL: readonly Delta['kind'][] = ['architecture_decision', 'product_decision', 'style_decision', 'constraint', 'rejected_approach', 'correction']
const WORDS = ['cache', 'SQLite', 'no Postgres', 'tabs', '"quoted"', 'naïve', 'emoji 👍', 'line\nbreak', '\\ back', '']

function randomText(rand: () => number, max: number): string {
  const length = 1 + Math.floor(rand() * 6)
  const text = Array.from({ length }, () => WORDS[Math.floor(rand() * WORDS.length)] ?? '').join(' ')
  return text.slice(0, max) === '' ? 'x' : text.slice(0, max)
}

function randomMemory(rand: () => number): Memory {
  const pick = <T,>(items: readonly T[]): T => {
    const item = items[Math.floor(rand() * items.length)]
    if (item === undefined) throw new Error('empty pick')
    return item
  }
  const flag = (): boolean => rand() < 0.5
  return {
    version: 1,
    decisions: Array.from({ length: Math.floor(rand() * 8) }, () => ({ area: pick(AREAS_ALL), topic: randomText(rand, 80).replace(/^x$/, ''), statement: randomText(rand, MAX_TEXT) })),
    queue: Array.from({ length: Math.floor(rand() * 8) }, (_, n) => ({
      id: hex16(Math.floor(rand() * 2 ** 31) * 2 + n),
      kind: pick(KINDS_ALL),
      statement: randomText(rand, MAX_TEXT),
      rejectedAlternative: flag() ? null : randomText(rand, MAX_TEXT),
      rationale: flag() ? null : randomText(rand, MAX_TEXT),
      source: flag() ? 'explicit_user' : 'contextual_resolution',
      evidence: randomText(rand, MAX_TEXT),
      friction: { corrective: flag(), regression: flag(), subtle: flag() },
      session: 'session-' + Math.floor(rand() * 3),
      at: T0 + Math.floor(rand() * 1e6),
    })),
    consolidatedAt: Math.floor(rand() * T0),
    failure: flag() ? null : { at: T0, count: 1 + Math.floor(rand() * 5), message: randomText(rand, MAX_TEXT) },
  }
}

test('property: every record the pack can write reads back as itself through JSON', () => {
  const seed = 0xdec15
  const rand = generator(seed)
  for (let index = 0; index < 500; index += 1) {
    const memory = randomMemory(rand)
    expect(['seed ' + seed + ' case ' + index, readMemory(JSON.parse(JSON.stringify(memory)))]).toEqual(['seed ' + seed + ' case ' + index, { kind: 'read', memory }])
  }
})

// Extraction.

test('worthReading: a slash command never, and at least the setting in code points, never fewer than two', () => {
  expect(worthReading('/compact now please', 1)).toBe(false)
  expect(worthReading('  y  ', 1)).toBe(false)
  expect(worthReading('ok', 1)).toBe(true)
  expect(worthReading('👍👍', 2)).toBe(true)
  expect(worthReading('👍👍', 3)).toBe(false)
  expect(worthReading('use sqlite please', 16)).toBe(true)
  expect(worthReading('use sqlite', 16)).toBe(false)
})

test('extractionInput: the prompt, the previous user message and the last assistant words as referents, code left out', () => {
  const rows = [
    { role: 'user', text: 'old prompt' },
    { role: 'user', text: 'Which store?' },
    { role: 'assistant', text: 'Options:\n1. SQLite\n2. Postgres\n\x60\x60\x60sql\nselect 1\n\x60\x60\x60' },
    { role: 'user', text: 'opt 1' },
  ] as const
  expect(extractionInput('opt 1', rows)).toBe(
    [
      '<previous-user-message purpose="referent context only, never evidence">',
      'Which store?',
      '</previous-user-message>',
      '<assistant-context purpose="referent context only, never evidence">',
      'Options: 1. SQLite 2. Postgres [code omitted]',
      '</assistant-context>',
      '<user-prompt>',
      'opt 1',
      '</user-prompt>',
    ].join('\n'),
  )
  expect(extractionInput('first', [])).toBe('<user-prompt>\nfirst\n</user-prompt>')
  expect(extractionInput('x', [{ role: 'assistant', text: 'a'.repeat(900) }])).toContain('a'.repeat(800) + '\n</assistant-context>')
})

const ORIGIN = { session: 'session-9', at: T0, newId: (() => { let n = 0; return () => hex16((n += 1)) })() }
const reply = (deltas: readonly unknown[]): string => JSON.stringify({ deltas })
const CANDIDATE = {
  kind: 'architecture_decision',
  statement: 'The local cache uses SQLite, not Postgres.',
  source: 'explicit_user',
  evidence: 'use SQLite, not Postgres',
  friction: { corrective: false, regression: false, subtle: true },
}

test('admitDeltas: evidence must be an exact substring of the prompt the model saw; each delta stands alone', () => {
  const prompt = 'For the cache, use SQLite, not Postgres. Postgres is too heavy.'
  const admitted = admitDeltas(
    'Here: ' + reply([CANDIDATE, { ...CANDIDATE, evidence: 'use sqlite' }, { ...CANDIDATE, kind: 'whim' }, { ...CANDIDATE, rationale: 'Postgres is too heavy.', rejectedAlternative: '' }]) + ' done',
    prompt,
    ORIGIN,
  )
  expect(admitted.refused).toBe(2)
  expect(admitted.deltas.map((item) => [item.statement, item.evidence, item.rationale, item.rejectedAlternative, item.session, item.at])).toEqual([
    [CANDIDATE.statement, CANDIDATE.evidence, null, null, 'session-9', T0],
    [CANDIDATE.statement, CANDIDATE.evidence, 'Postgres is too heavy.', null, 'session-9', T0],
  ])
  expect(admitDeltas('no json at all', prompt, ORIGIN)).toEqual({ deltas: [], refused: 1 })
  expect(admitDeltas(JSON.stringify({ decisions: [] }), prompt, ORIGIN)).toEqual({ deltas: [], refused: 1 })
  expect(admitDeltas(reply([]), prompt, ORIGIN)).toEqual({ deltas: [], refused: 0 })
})

test('admitDeltas: long evidence keeps its start, still a substring, and a statement past the cap is refused', () => {
  const prompt = 'é'.repeat(MAX_TEXT + 40)
  const [long] = admitDeltas(reply([{ ...CANDIDATE, evidence: prompt }]), prompt, ORIGIN).deltas
  expect(long?.evidence.length).toBe(MAX_TEXT)
  expect(prompt.includes(long?.evidence ?? '-')).toBe(true)
  expect(admitDeltas(reply([{ ...CANDIDATE, evidence: 'é', statement: 's'.repeat(MAX_TEXT + 1) }]), prompt, ORIGIN).refused).toBe(1)
})

test('admitDeltas: evidence is cut by the length the stored schema counts, never inside a character, so the record still reads', () => {
  const evidence = 'a'.repeat(MAX_TEXT - 1) + '\u{1F600} and more'
  const [cut] = admitDeltas(reply([{ ...CANDIDATE, evidence }]), evidence, ORIGIN).deltas
  expect(cut?.evidence).toBe('a'.repeat(MAX_TEXT - 1))
  expect(readMemory(memoryOf({ queue: cut === undefined ? [] : [cut] })).kind).toBe('read')
})

test('property: clip keeps the longest start in whole characters within the limit', () => {
  const rand = generator(11)
  const chars = ['a', 'é', '한', '\u{1F600}', '\u{1D11E}']
  const bad: string[] = []
  for (let n = 0; n < 500; n += 1) {
    const text = Array.from({ length: Math.floor(rand() * 40) }, () => chars[Math.floor(rand() * chars.length)] ?? 'a').join('')
    const max = Math.floor(rand() * 45)
    const cut = clip(text, max)
    const last = cut.charCodeAt(cut.length - 1)
    const whole = cut === '' || last < 0xd800 || last > 0xdbff
    if (!text.startsWith(cut) || cut.length > max || cut.length < Math.min(text.length, max) - 1 || !whole) bad.push(JSON.stringify({ text, max, cut }))
  }
  expect(bad).toEqual([])
})

test('appendDeltas keeps the newest MAX_QUEUE deltas and counts the ones it drops', () => {
  const full = memoryOf({ queue: Array.from({ length: MAX_QUEUE }, (_, n) => delta(n)) })
  const { memory, dropped } = appendDeltas(full, [delta(1000), delta(1001)])
  expect(dropped).toBe(2)
  expect(memory.queue.length).toBe(MAX_QUEUE)
  expect(memory.queue[0]?.id).toBe(hex16(2))
  expect(memory.queue.at(-1)?.id).toBe(hex16(1001))
})

// Consolidation.

test('nextMergeAt: one interval after the claim; after failures the wait doubles, from one minute up to six hours', () => {
  const claimed = memoryOf({ consolidatedAt: T0, queue: [delta(1)] })
  expect(nextMergeAt(claimed, 5)).toBe(T0 + 5 * MINUTE)
  expect(isDue(claimed, 5, T0 + 5 * MINUTE - 1)).toBe(false)
  expect(isDue(claimed, 5, T0 + 5 * MINUTE)).toBe(true)
  expect(isDue({ ...claimed, queue: [] }, 5, T0 + 60 * MINUTE)).toBe(false)
  const once = withFailure(claimed, T0 + MINUTE, 'no')
  expect(once.failure).toEqual({ at: T0 + MINUTE, count: 1, message: 'no' })
  expect(nextMergeAt(once, 5)).toBe(T0 + 6 * MINUTE)
  expect(nextMergeAt(withFailure(once, T0 + MINUTE, 'no'), 5)).toBe(T0 + 11 * MINUTE)
  expect(nextMergeAt(withFailure(memoryOf({ consolidatedAt: T0 }), T0, 'no'), 0)).toBe(T0 + MINUTE)
  const many = memoryOf({ consolidatedAt: T0, failure: { at: T0, count: 30, message: 'no' } })
  expect(nextMergeAt(many, 5)).toBe(T0 + 6 * 60 * MINUTE)
  // A failure older than the last claim no longer counts.
  expect(nextMergeAt(memoryOf({ consolidatedAt: T0, failure: { at: T0 - 1, count: 3, message: 'no' } }), 5)).toBe(T0 + 5 * MINUTE)
  expect(claim(once, T0 + 9).consolidatedAt).toBe(T0 + 9)
})

const list = (decisions: readonly Decision[]): string => JSON.stringify({ decisions })

test('readConsolidation: a list of each statement once; prose around it is read; a wipe or a bad shape is refused', () => {
  const kept = [decision('A.'), decision('B.', 'style', 'voice')]
  expect(readConsolidation('Result:\n' + list([...kept, decision('A.')]), [])).toEqual({ kind: 'list', decisions: kept })
  expect(readConsolidation(list([]), [])).toEqual({ kind: 'list', decisions: [] })
  expect(readConsolidation(list([]), kept)).toEqual({ kind: 'refused', reason: 'the reply would wipe every decision' })
  expect(readConsolidation(JSON.stringify({ decisions: [{ area: 'ops', topic: '', statement: 'x' }] }), []).kind).toBe('refused')
  expect(readConsolidation(list(Array.from({ length: MAX_DECISIONS + 1 }, (_, n) => decision('d' + n))), []).kind).toBe('refused')
  expect(readConsolidation('', []).kind).toBe('refused')
  // A secret's stand-in belongs to one conversation, so no decision keeps one.
  const standIns = [decision('Deploy with $CCMP_AWS_ACCESS_KEY_1 set.'), decision('Use ${CCMP_3}.'), decision('Never log ⟦SECRET:API_KEY:REDACTED⟧.'), decision('Fine.', 'product', 'CCMP_GITHUB_TOKEN_2')]
  expect(readConsolidation(list([...standIns, decision('Keep CCMP_ out of names.')]), [])).toEqual({ kind: 'list', decisions: [decision('Keep CCMP_ out of names.')] })
})

test('applyConsolidation replaces the list and drops only the consumed deltas, unless the list changed since', () => {
  const basis = [decision('A.')]
  const memory = memoryOf({ decisions: basis, queue: [delta(1), delta(2)], failure: { at: T0, count: 1, message: 'no' } })
  const next = [decision('A.'), decision('C.')]
  expect(applyConsolidation(memory, basis, next, new Set([hex16(1)]))).toEqual({
    kind: 'write',
    memory: { ...memory, decisions: next, queue: [delta(2)], failure: null },
    result: 'applied',
  })
  expect(applyConsolidation({ ...memory, decisions: [] }, basis, next, new Set([hex16(1)]))).toEqual({ kind: 'keep', result: 'superseded' })
})

// The section and /decisions.

test('sectionText groups by area then topic, keeps whole bullets within the token limit, and is null with none', () => {
  const decisions = [decision('Prose is plain.', 'style', 'voice'), decision('Use SQLite.', 'architecture', 'store'), decision('Off by default.', 'product', 'defaults'), decision('One gate.', 'architecture', 'outbound')]
  const section = sectionText(decisions, 15_000)
  expect(section?.text).toBe(
    [
      '## Project decisions',
      '',
      'These decisions were made in earlier sessions of this project and earned their place by friction. Follow them unless the person overrides one.',
      '',
      '### Architecture',
      '- outbound: One gate.',
      '- store: Use SQLite.',
      '',
      '### Product',
      '- defaults: Off by default.',
      '',
      '### Style',
      '- voice: Prose is plain.',
    ].join('\n'),
  )
  expect(section?.shown).toBe(4)
  const tight = sectionText(decisions, 60)
  expect([tight?.shown, tight?.left]).toEqual([2, 2])
  expect((tight?.text.length ?? 0) <= 240).toBe(true)
  expect(sectionText(decisions, 10)).toBe(null)
  expect(sectionText([], 15_000)).toBe(null)
})

test('readCommand and deleteDecision: a list, a delete by a six-digit id, or the usage', () => {
  expect(readCommand('')).toEqual({ kind: 'list' })
  expect(readCommand('  delete  A1B2C3 ')).toEqual({ kind: 'delete', id: 'a1b2c3' })
  for (const args of ['delete', 'delete xyz', 'delete a1b2c3 extra', 'remove a1b2c3']) expect(readCommand(args)).toEqual({ kind: 'usage' })
  const memory = memoryOf({ decisions: [decision('A.'), decision('B.')] })
  const id = decisionId('A.')
  expect(id).toMatch(/^[0-9a-f]{6}$/)
  expect(deleteDecision(memory, id)).toEqual({ kind: 'write', memory: { ...memory, decisions: [decision('B.')] }, result: { kind: 'deleted', decision: decision('A.') } })
  expect(deleteDecision(memory, '000000')).toEqual({ kind: 'keep', result: { kind: 'missing' } })
  expect(deleteDecision(memoryOf({ decisions: [decision('A.'), decision('A.', 'style')] }), id)).toEqual({ kind: 'keep', result: { kind: 'ambiguous', count: 2 } })
})

// Sessions sharing the record.

type Slot = { value: unknown; version: number }

/** A store with $.store's compare-and-set, where every read and write waits a random number of turns, so actors interleave. */
function sharedStore(rand: () => number): { readonly store: VersionedStore; readonly peek: () => unknown } {
  const slots = new Map<string, Slot>()
  const pause = async (): Promise<void> => {
    for (let turn = Math.floor(rand() * 4); turn > 0; turn -= 1) await Promise.resolve()
  }
  return {
    store: {
      get: async (key) => {
        await pause()
        const slot = slots.get(key)
        return { value: slot === undefined ? undefined : JSON.parse(JSON.stringify(slot.value)), version: slot?.version ?? 0 }
      },
      set: async (key, value, ifVersion) => {
        await pause()
        const version = slots.get(key)?.version ?? 0
        if (version !== ifVersion) return false
        slots.set(key, { value: JSON.parse(JSON.stringify(value)), version: version + 1 })
        return true
      },
    },
    peek: () => slots.get(KEY)?.value,
  }
}

test('property: sessions that queue, delete and consolidate at once lose no delta and bring back no deleted decision', async () => {
  const seed = 0x5eed5
  const rand = generator(seed)
  for (let run = 0; run < 60; run += 1) {
    const where = 'seed ' + seed + ' run ' + run
    const { store, peek } = sharedStore(rand)
    await updateMemory(store, KEY, () => ({ kind: 'write', memory: memoryOf({ decisions: [decision('Seed one.'), decision('Seed two.')] }), result: null }))
    const queued = new Set<string>()
    const consumed = new Set<string>()
    const deleted = new Set<string>()
    let next = 0
    const append = async (): Promise<void> => {
      next += 1
      const made = delta(next, { statement: 'From delta ' + next })
      const done = await updateMemory(store, KEY, (memory) => ({ kind: 'write', memory: appendDeltas(memory, [made]).memory, result: null }))
      if (done.kind === 'done') queued.add(made.id)
    }
    const remove = async (): Promise<void> => {
      const { value } = await store.get(KEY)
      const read = readMemory(value)
      const target = read.kind === 'read' ? read.memory.decisions[Math.floor(rand() * read.memory.decisions.length)] : undefined
      if (target === undefined) return
      const done = await updateMemory(store, KEY, (memory) => deleteDecision(memory, decisionId(target.statement)))
      if (done.kind === 'done' && done.result.kind === 'deleted') deleted.add(done.result.decision.statement)
    }
    const consolidate = async (): Promise<void> => {
      const claimed = await updateMemory<Memory | null>(store, KEY, (memory) =>
        memory.queue.length > 0 ? { kind: 'write', memory: claim(memory, T0), result: memory } : { kind: 'keep', result: null },
      )
      if (claimed.kind !== 'done' || claimed.result === null) return
      const basis = claimed.result
      await Promise.resolve()
      // The fake model keeps the list and adds one decision per delta it read.
      const decisions = [...basis.decisions, ...basis.queue.map((item) => decision(item.statement))]
      const ids = new Set(basis.queue.map((item) => item.id))
      const applied = await updateMemory(store, KEY, (memory) => applyConsolidation(memory, basis.decisions, decisions, ids))
      if (applied.kind === 'done' && applied.result === 'applied') for (const id of ids) consumed.add(id)
    }
    const actors = Array.from({ length: 4 + Math.floor(rand() * 6) }, () => {
      const roll = rand()
      return roll < 0.5 ? append() : roll < 0.75 ? remove() : consolidate()
    })
    await Promise.all(actors)
    const final = readMemory(peek())
    expect([where, final.kind]).toEqual([where, 'read'])
    if (final.kind !== 'read') continue
    const left = new Set(final.memory.queue.map((item) => item.id))
    for (const id of queued) expect([where, id, left.has(id) !== consumed.has(id)]).toEqual([where, id, true])
    for (const statement of deleted) expect([where, final.memory.decisions.some((item) => item.statement === statement)]).toEqual([where, false])
  }
})

test('updateMemory never writes over a record it cannot read, nor one that would not read back', async () => {
  const { store, peek } = sharedStore(() => 0)
  await store.set(KEY, EMPTY, 0)
  const frozen: VersionedStore = {
    get: async () => ({ value: { version: 2, decisions: 'elsewhere' }, version: 1 }),
    set: async () => {
      throw new Error('written')
    },
  }
  expect(await updateMemory(frozen, KEY, () => ({ kind: 'write', memory: EMPTY, result: null }))).toEqual({ kind: 'unreadable', reason: 'a newer cc-modpack saved them (form 2)' })
  const tooLong = memoryOf({ decisions: [decision('x'.repeat(MAX_TEXT + 1))] })
  expect((await updateMemory(store, KEY, () => ({ kind: 'write', memory: tooLong, result: null }))).kind).toBe('unreadable')
  expect(peek()).toEqual(EMPTY)
  const busy: VersionedStore = { get: async () => ({ value: undefined, version: 0 }), set: async () => false }
  expect(await updateMemory(busy, KEY, () => ({ kind: 'write', memory: EMPTY, result: null }))).toEqual({ kind: 'contended' })
})

// The feature in the engine.

const BASE: readonly PromptComposeSection[] = [{ id: 'intro', text: 'The base prompt.', scope: 'shared' }]
const ON = { decision_memory: true } as const
type Answer = (e: ModelCompleteInput) => ModelCompleteResult | Promise<ModelCompleteResult>
const USAGE_ZERO = { input_tokens: 1, output_tokens: 1, cache_read_input_tokens: 0, cache_creation_input_tokens: 0 }
const answered = (text: string): ModelCompleteResult => ({ isAnswered: true, text, usage: USAGE_ZERO, model: 'claude-haiku-5-5', isSchemaApplied: true })

type Floor = {
  readonly asked: ModelCompleteInput[]
  readonly registered: string[]
  readonly clock: ReturnType<typeof mock.clock>
  /** What the store holds under the project's key. */
  readonly peek: () => unknown
}

/** The engine beneath the pack: a project at /proj, a store, a clock, a transcript, and a model that answers as told. */
function floor(
  on: On,
  answer: Answer,
  stored: Readonly<Record<string, unknown>> = {},
  rows: readonly SessionMessage[] = [],
  variables: Readonly<Record<string, string>> = {},
): Floor {
  const asked: ModelCompleteInput[] = []
  const registered: string[] = []
  on('session.start', ($$, e) => ({ cwd: e.cwd }))
  on('command.register', ($$, e) => {
    registered.push(e.name)
    return { value: { command: e.name } }
  })
  on('settings.read', () => ({ value: {} }))
  on('session.root', () => ({ value: ROOT }))
  on('session.id', () => ({ value: 'session-1' }))
  on('session.messages', () => ({ value: [...rows] }))
  on('session.waitUntil', () => ({ value: undefined }))
  on('fs.read', ($$, e) => (e.path === ROOT + '/CLAUDE.md' ? { value: '# Rules\nUse tabs.' } : { deny: 'ENOENT' }))
  on('model.complete', async ($, e) => {
    asked.push(e)
    return { value: await answer(e) }
  })
  on('ui.invalidate', () => ({ value: undefined }))
  on('prompt.submit', ($$, e) => ({ text: e.text }))
  on('prompt.compose', () => ({ sections: BASE }))
  // $.store with its versions, so a test can read what was written.
  const slots = new Map<string, { readonly value: unknown; readonly version: number }>(Object.entries(stored).map(([key, value]) => [key, { value, version: 1 }]))
  on('store.get', ($, e) => {
    const slot = slots.get(e.key)
    return e.isVersioned === true ? { value: slot?.value, version: slot?.version ?? 0 } : { value: slot?.value }
  })
  on('store.set', ($, e) => {
    const version = slots.get(e.key)?.version ?? 0
    if (e.ifVersion !== undefined && e.ifVersion !== version) return { value: { isSet: false, version } }
    slots.set(e.key, { value: JSON.parse(JSON.stringify(e.value)), version: version + 1 })
    return { value: e.ifVersion === undefined ? undefined : { isSet: true, version: version + 1 } }
  })
  mock.env(on, variables)
  const clock = mock.clock(on, { now: T0 })
  return { asked, registered, clock, peek: () => slots.get(KEY)?.value }
}

const start = ($: Engine) => $.session.start({ cwd: ROOT, surface: null, isInteractive: false })
const submit = ($: Engine, text: string, kind: 'composer' | 'sdk' | 'peer' = 'composer') => $.prompt.submit({ text, wait: false, origin: { kind } })
const compose = ($: Engine) => $.prompt.compose({ model: 'claude-opus-5-5', promptModel: 'claude-opus-5-5', surfaces: [], tools: [], outputStyle: null, traits: [] })
const command = async ($: Engine, name: string, args = ''): Promise<string> =>
  (await $.command.run({ command: name, args, origin: { kind: 'composer' }, presentation: { isFullscreen: false, columns: 200 } })).text ?? ''
const stored = (at: Floor): Memory => {
  const read = readMemory(at.peek())
  if (read.kind !== 'read') throw new Error('unreadable: ' + read.reason)
  return read.memory
}
const row = (text: string): RegExp => new RegExp('\\n {2}Decision memory +' + text.replace(/[.*+?^$\x7b}()|[\]\\]/g, '\\$&') + '\\n')
const extraction = (deltas: readonly unknown[]): Answer => (e) => (e.system === EXTRACT_SYSTEM ? answered(reply(deltas)) : answered(list([])))

test('off: no command, no section, no model call and nothing stored', async ($, on) => {
  const at = floor(on, extraction([CANDIDATE]))
  const { asked, registered, clock } = at
  await start($)
  await submit($, 'For the cache, use SQLite, not Postgres, please.')
  await clock.settle()
  expect(registered).toEqual(['modpack'])
  expect((await compose($)).sections).toEqual(BASE)
  expect(asked).toEqual([])
  expect(at.peek()).toBe(undefined)
})

test('on: a prompt is read off its path, through the outbound gate, and its admitted deltas are queued', { options: { ...ON, typesafe_key: 'ts-fake-key-0f3a9c1d27' } }, async ($, on) => {
  const prompt = 'For the cache, use SQLite, not Postgres. Key ts-fake-key-0f3a9c1d27 stays out.'
  const transcript: SessionMessage[] = [
    { role: 'user', text: 'Which store?', toolUses: [] },
    { role: 'assistant', text: 'SQLite or Postgres? Key ts-fake-key-0f3a9c1d27.', toolUses: [] },
    { role: 'user', text: prompt, toolUses: [] },
  ]
  const at = floor(on, extraction([CANDIDATE, { ...CANDIDATE, evidence: 'not in the prompt' }]), { [KEY]: memoryOf({ consolidatedAt: T0 }) }, transcript)
  const { asked, registered, clock } = at
  await start($)
  expect(registered).toEqual(['modpack', 'decisions'])
  expect(await submit($, prompt)).toEqual({ text: prompt })
  await clock.settle()
  expect(asked.length).toBe(1)
  const [request] = asked
  expect(request?.model).toBe('haiku')
  expect(request?.system).toBe(EXTRACT_SYSTEM)
  expect(request?.schema).toEqual(EXTRACT_SCHEMA)
  expect(request?.prompt).toBe(
    [
      '<previous-user-message purpose="referent context only, never evidence">',
      'Which store?',
      '</previous-user-message>',
      '<assistant-context purpose="referent context only, never evidence">',
      'SQLite or Postgres? Key ⟦SECRET:TYPESAFE_KEY:REDACTED⟧.',
      '</assistant-context>',
      '<user-prompt>',
      'For the cache, use SQLite, not Postgres. Key ⟦SECRET:TYPESAFE_KEY:REDACTED⟧ stays out.',
      '</user-prompt>',
    ].join('\n'),
  )
  const memory = stored(at)
  expect(memory.queue.map((item) => [item.statement, item.evidence, item.session, item.at])).toEqual([[CANDIDATE.statement, CANDIDATE.evidence, 'session-1', T0]])
  expect(memory.queue[0]?.id).toMatch(/^[0-9a-f]{16}$/)
  expect(await command($, 'modpack')).toMatch(row("on: 0 decisions kept, 1 waiting; none in this session's prompt"))
})

test('a slash command, a short prompt, a meta prompt and a prompt from no person are not read', { options: { ...ON, decision_memory_min_prompt_length: 20 } }, async ($, on) => {
  const at = floor(on, extraction([CANDIDATE]))
  const { asked, clock } = at
  await start($)
  await submit($, 'short one')
  await submit($, 'a peer session sent this long message', 'peer')
  await $.prompt.submit({ text: 'a long enough prompt the engine queued as meta', wait: false, origin: { kind: 'composer' }, isMeta: true })
  // A command's prompt, as its expansion reads, so only the command field tells it apart.
  await $.prompt.submit({ text: 'the hello command expanded to this long prompt', wait: false, origin: { kind: 'composer' }, command: { name: 'hello', args: '' } })
  await clock.settle()
  expect(asked).toEqual([])
  await submit($, 'a long enough prompt from the SDK host', 'sdk')
  await clock.settle()
  expect(asked.length).toBe(1)
})

test('a model call that gives no text leaves a receipt and stores nothing', { options: ON }, async ($, on) => {
  const at = floor(on, () => ({ isAnswered: false, reason: 'api-error', status: 529, error: 'overloaded', usage: USAGE_ZERO }))
  const { clock } = at
  await start($)
  await submit($, 'For the cache, use SQLite, not Postgres.')
  await clock.settle()
  expect(at.peek()).toBe(undefined)
  expect(await command($, 'modpack')).toMatch(/fell back: a prompt was not read for decisions: the model call failed \(overloaded, HTTP 529\)/)
})

test('past four prompts in line one is skipped with a receipt, and the line drains', { options: ON }, async ($, on) => {
  let open = (): void => {}
  const gate = new Promise<void>((resolve) => {
    open = resolve
  })
  const empty = memoryOf({ consolidatedAt: T0 })
  const at = floor(
    on,
    async () => {
      await gate
      return answered(reply([]))
    },
    { [KEY]: empty },
  )
  await start($)
  for (let n = 1; n <= 6; n += 1) await submit($, 'prompt number ' + n + ' is long enough')
  await at.clock.settle()
  expect(at.asked.length).toBe(1)
  open()
  await at.clock.settle()
  expect(at.asked.map((e) => e.prompt.split('\n')[1])).toEqual([1, 2, 3, 4].map((n) => 'prompt number ' + n + ' is long enough'))
  expect(at.peek()).toEqual(empty)
  expect(await command($, 'modpack')).toMatch(/fell back: a prompt was not read for decisions, because 4 were already waiting\n/)
  await submit($, 'prompt number 7 is long enough')
  await at.clock.settle()
  expect(at.asked.length).toBe(5)
})

test('a prompt queued behind a slow extraction keeps the referents it entered with', { options: ON }, async ($, on) => {
  let open = (): void => {}
  const gate = new Promise<void>((resolve) => {
    open = resolve
  })
  const transcript: SessionMessage[] = [
    { role: 'user', text: 'Which store?', toolUses: [] },
    { role: 'assistant', text: 'SQLite or Postgres?', toolUses: [] },
  ]
  const at = floor(
    on,
    async () => {
      await gate
      return answered(reply([]))
    },
    { [KEY]: memoryOf({ consolidatedAt: T0 }) },
    transcript,
  )
  await start($)
  await submit($, 'For the cache, use SQLite, not Postgres.')
  transcript.push({ role: 'user', text: 'For the cache, use SQLite, not Postgres.', toolUses: [] }, { role: 'assistant', text: 'Done. Should every service share it?', toolUses: [] })
  await submit($, 'Yes, go with that for all of them')
  transcript.push({ role: 'user', text: 'Yes, go with that for all of them', toolUses: [] }, { role: 'assistant', text: 'Light or dark UI theme?', toolUses: [] })
  await at.clock.settle()
  open()
  await at.clock.settle()
  const second = at.asked[1]?.prompt ?? ''
  expect(at.asked.length).toBe(2)
  expect(second).toContain('Done. Should every service share it?')
  expect(second).not.toContain('Light or dark UI theme?')
})

const KEPT = memoryOf({ decisions: [decision('The local cache uses SQLite, not Postgres.', 'architecture', 'store')], consolidatedAt: T0 })

test('the section is the list as session start read it, the same bytes all session, even after the list changes', { options: ON }, async ($, on) => {
  const at = floor(on, (e) => (e.system === EXTRACT_SYSTEM ? answered(reply([CANDIDATE])) : answered(list([decision('Changed.')]))), { [KEY]: KEPT })
  const { clock } = at
  await start($)
  const first = await compose($)
  expect(first.sections.slice(0, -1)).toEqual(BASE)
  expect(first.sections.at(-1)).toEqual({ id: 'cc-modpack:decision-memory', text: sectionText(KEPT.decisions, 15_000)?.text, scope: 'session' })
  await submit($, 'For the cache, use SQLite, not Postgres, always.')
  await clock.advance(10 * MINUTE)
  expect(stored(at).decisions).toEqual([decision('Changed.')])
  expect(await compose($)).toEqual(first)
  expect(await command($, 'modpack')).toMatch(row("on: 1 decision kept, 0 waiting; 1 in this session's prompt"))
})

test('a consolidation runs when due: it claims the window, sends the list, the docs and the queue, and replaces the list', { options: { ...ON, decision_memory_consolidate_minutes: 5 } }, async ($, on) => {
  const waiting = memoryOf({ ...KEPT, consolidatedAt: T0 - 4 * MINUTE, queue: [delta(1, { statement: 'Prose stays plain.', evidence: 'plain prose' })] })
  const merged = [...KEPT.decisions, decision('Prose stays plain.', 'style', 'voice')]
  const at = floor(on, () => answered(list(merged)), { [KEY]: waiting })
  const { asked, clock } = at
  await start($)
  await clock.settle()
  expect(asked).toEqual([])
  await clock.advance(MINUTE)
  expect(asked.length).toBe(1)
  const [request] = asked
  expect([request?.system, request?.schema, request?.model]).toEqual([CONSOLIDATE_SYSTEM, CONSOLIDATE_SCHEMA, 'haiku'])
  expect(request?.prompt).toContain('- [architecture] (store) The local cache uses SQLite, not Postgres.')
  expect(request?.prompt).toContain('<project-docs>\n--- CLAUDE.md ---\n# Rules\nUse tabs.\n</project-docs>')
  expect(request?.prompt).toContain('### session session-1\n- kind=architecture_decision; statement="Prose stays plain."; evidence="plain prose"')
  expect(stored(at)).toEqual({ ...waiting, decisions: merged, queue: [], consolidatedAt: T0 + MINUTE })
  // Due again only with deltas waiting.
  await clock.advance(10 * MINUTE)
  expect(asked.length).toBe(1)
})

test('the consolidation input passes the outbound gate, so a key the record holds never reaches the model', { options: { ...ON, decision_memory_consolidate_minutes: 1 } }, async ($, on) => {
  // AWS's documented example access key id.
  const key = 'AKIAIOSFODNN7EXAMPLE'
  const waiting = memoryOf({ ...KEPT, consolidatedAt: 0, queue: [delta(1, { statement: 'Deploys use the service key ' + key + '.', evidence: key })] })
  const { asked, clock } = floor(on, () => answered(list(KEPT.decisions)), { [KEY]: waiting })
  await start($)
  await clock.settle()
  expect(asked.length).toBe(1)
  expect(asked[0]?.prompt).not.toContain(key)
  expect(asked[0]?.prompt).toContain('statement="Deploys use the service key ⟦SECRET:AWS_ACCESS_KEY:REDACTED⟧."')
})

test('a failed consolidation counts a failure, keeps the queue and waits longer for the next', { options: { ...ON, decision_memory_consolidate_minutes: 1 } }, async ($, on) => {
  const waiting = memoryOf({ ...KEPT, consolidatedAt: 0, queue: [delta(1)] })
  const at = floor(on, () => answered(list([])), { [KEY]: waiting })
  const { asked, clock } = at
  await start($)
  await clock.settle()
  expect(asked.length).toBe(1)
  const after = stored(at)
  expect(after.queue).toEqual(waiting.queue)
  expect(after.decisions).toEqual(KEPT.decisions)
  expect(after.failure).toEqual({ at: T0, count: 1, message: 'the reply would wipe every decision' })
  expect(await command($, 'decisions')).toContain('\nThe last merge failed: the reply would wipe every decision\n')
  expect(await command($, 'modpack')).toMatch(/fell back: a consolidation failed: the reply would wipe every decision/)
  await clock.advance(MINUTE)
  expect(asked.length).toBe(2)
  expect(stored(at).failure?.count).toBe(2)
  expect(await command($, 'decisions')).toContain('\nThe last 2 merges failed: the reply would wipe every decision\n')
  // Two failures: the next waits two minutes.
  await clock.advance(MINUTE)
  expect(asked.length).toBe(2)
  await clock.advance(MINUTE)
  expect(asked.length).toBe(3)
})

test('/decisions lists the kept decisions with ids, deletes one by id, and says how to use it', { options: ON }, async ($, on) => {
  const at = floor(on, extraction([]), { [KEY]: memoryOf({ ...KEPT, queue: [delta(1)] }) })
  await start($)
  const id = decisionId('The local cache uses SQLite, not Postgres.')
  expect(await command($, 'decisions')).toBe(
    [
      'Decision memory for /proj',
      '',
      'Architecture',
      '  ' + id + '  store: The local cache uses SQLite, not Postgres.',
      '',
      '1 delta waits to be merged, in about 5 minutes.',
      "This session's prompt keeps the decisions it started with. " + USAGE,
    ].join('\n'),
  )
  expect(await command($, 'decisions', 'delete 000000')).toBe('No decision has the id 000000. ' + USAGE)
  expect(await command($, 'decisions', 'forget it')).toBe(USAGE)
  expect(await command($, 'decisions', 'delete ' + id)).toBe(
    'Deleted ' + id + ": The local cache uses SQLite, not Postgres.\nThis session's prompt keeps the decisions it started with; new sessions start without this one.",
  )
  expect(stored(at).decisions).toEqual([])
  expect((await compose($)).sections.at(-1)?.id).toBe('cc-modpack:decision-memory')
})

test('a record this version cannot read is never written over, and the prompt holds no decisions', { options: ON }, async ($, on) => {
  const newer = { version: 2, decisions: ['kept elsewhere'] }
  const at = floor(on, extraction([CANDIDATE]), { [KEY]: newer })
  const { asked, clock } = at
  await start($)
  await submit($, 'For the cache, use SQLite, not Postgres.')
  await clock.settle()
  expect(asked.length).toBe(1)
  expect(at.peek()).toEqual(newer)
  expect((await compose($)).sections).toEqual(BASE)
  expect(await command($, 'decisions')).toBe('The decisions kept for /proj cannot be read: a newer cc-modpack saved them (form 2). Decision memory leaves them as they are.')
  expect(await command($, 'decisions', 'delete abcdef')).toMatch(/^Nothing was deleted: the kept decisions cannot be read/)
  expect(await command($, 'modpack')).toMatch(/fell back: the decisions kept for this project cannot be read, so the prompt holds none and none are saved: a newer cc-modpack saved them \(form 2\)/)
})

test('with Secret masking on and its key not yet read, the gate refuses: nothing is sent and the section stays out all session', { options: { ...ON, secret_masking: true } }, async ($, on) => {
  const at = floor(on, extraction([CANDIDATE]), { [KEY]: KEPT })
  const { asked, clock } = at
  // No session start, so Secret masking never opened its masker.
  await submit($, 'For the cache, use SQLite, not Postgres.')
  await clock.settle()
  expect(asked).toEqual([])
  const ids = (await compose($)).sections.map((section) => section.id)
  expect(ids.includes('cc-modpack:decision-memory')).toBe(false)
  expect((await compose($)).sections.map((section) => section.id)).toEqual(ids)
  // Session start opens the gate, and the prompt still holds the same sections.
  await start($)
  await clock.settle()
  expect((await compose($)).sections.map((section) => section.id)).toEqual(ids)
})

test('a 429 leaves a receipt and stops nothing: the next prompt is read too', { options: ON }, async ($, on) => {
  const at = floor(on, () => ({ isAnswered: false, reason: 'api-error', status: 429, error: 'rate_limit', usage: USAGE_ZERO }), { [KEY]: memoryOf({ consolidatedAt: T0 }) })
  await start($)
  await submit($, 'For the cache, use SQLite, not Postgres.')
  await at.clock.settle()
  await submit($, 'Errors are one plain sentence, never a stack trace.')
  await at.clock.settle()
  expect(at.asked.length).toBe(2)
  expect(await command($, 'modpack')).toMatch(/a prompt was not read for decisions: the model call failed \(rate_limit, HTTP 429\)/)
})

test("with the billing line off, the pack's model call agent reads the prompt in place of a direct model call", { options: ON }, async ($, on) => {
  const at = floor(on, extraction([CANDIDATE]), { [KEY]: memoryOf({ consolidatedAt: T0 }) }, [], { CLAUDE_CODE_ATTRIBUTION_HEADER: '0' })
  const spawns: { readonly description: string; readonly prompt: string }[] = []
  const types: { readonly name: string; readonly model: string | undefined }[] = []
  on('agent.register', ($$, e) => {
    types.push({ name: e.name, model: e.model })
    return { value: { agent: 'cc-modpack:' + e.name } }
  })
  on('agent.spawn', ($$, e) => {
    spawns.push({ description: e.description, prompt: e.prompt })
    return { model: 'claude-haiku-5-5', agentId: 'dropped-by-the-kit' }
  })
  on('agent.report', ($$, e) => ({ text: e.text }))
  on('agent.offer', () => ({ isOffered: true }))
  await start($)
  await submit($, 'For the cache, use SQLite, not Postgres.')
  await at.clock.settle()
  // The model is never offered a call agent's type.
  const offered = (agent: string) => $.agent.offer({ agent, description: 'x', source: 'plugin', provider: { plugin: 'cc-modpack@inline', tier: 'user' } })
  expect(await offered('cc-modpack:model-call-1')).toEqual({ isOffered: false })
  expect(await offered('Explore')).toEqual({ isOffered: true })
  // The kit drops a spawn's agentId and leaves its subagentType unset: tests/calls.test.ts follows a reply from its report.
  expect(types).toEqual([{ name: 'model-call-1', model: 'haiku' }])
  expect(spawns.map((spawn) => spawn.description)).toEqual(['Decision memory: read a prompt'])
  expect(spawns[0]?.prompt.startsWith('<instructions>\n' + EXTRACT_SYSTEM + '\n</instructions>\n\n')).toBe(true)
  expect(spawns[0]?.prompt.endsWith(JSON.stringify(EXTRACT_SCHEMA))).toBe(true)
  expect(at.asked).toEqual([])
  // A call agent's report never reaches the conversation.
  const report = await $.agent.report({ agentId: 'call-1', subagentType: 'cc-modpack:model-call-1', provider: { plugin: 'cc-modpack@inline', tier: 'user' }, status: 'completed', text: reply([CANDIDATE]) })
  expect(report).toEqual({ consumed: "the pack reads its model call's reply itself" })
})
