import type { HttpResponse, On, ToolCallResult } from 'claude-code'
import { expect, mock, test, type Engine, type MockClock } from 'claude-code/testing'
import { parse } from '../hooks/core/config'
import { EnvKeys } from '../hooks/core/key-variable'
import { Outbound } from '../hooks/core/outbound'
import { renderScorecard, riskOf, type Answers, type Verdict } from '../hooks/core/judge.lib'
import { installEditScorecard } from '../hooks/features/edit-scorecard'
import { ADVICE, card, changeOf, configFolder, holdMs, HOLD_MS, isClaudeFile, MARKS, MAX_OVERRIDES, callKey, Overrides, skipLine, TurnChanges, type Label } from '../hooks/features/edit-scorecard.lib'
import * as v from '../hooks/vendor/valibot/index.mjs'

const KEY = 'ts-test-key-0123456789abcdef'
const ON = { edit_scorecard: true, typesafe_key: KEY } as const
const TURN_END = { ...ON, edit_scorecard_cadence: 'turn-end' } as const
const JUDGE_URL = 'https://api.typesafe.ai/v1/systemone'
const MODEL = 'jev-1.14.0'
const OK = { result: 'ok' }

// What the fake judge answers, chosen by a word in the reviewed text.
const CLEAN = { type: 'score', probabilities: { '0': 0.05, '1': 0.05, '2': 0.9 } } as const
const DEFECT = { type: 'score', probabilities: { '0': 0.95, '1': 0.03, '2': 0.02 } } as const
const DOUBT = { type: 'score', probabilities: { '0': 0.4, '1': 0.4, '2': 0.2 } } as const

const Body = v.object({
  model: v.string(),
  state: v.record(v.string(), v.string()),
  questions: v.record(v.string(), v.looseObject({ type: v.picklist(['noul', 'score']) })),
})
type Body = v.InferOutput<typeof Body>

type Judged = { readonly url: string; readonly body: Body; readonly answers: Answers }
type Judge = { readonly judged: Judged[] }

const respond = (status: number, text: string): HttpResponse => ({ status, ok: status >= 200 && status < 300, headers: {}, text })

/** The answers a judge gives the body: a defect on correctness for DEFECT, a doubt for DOUBT, else clean. */
function answersFor(body: Body): Answers {
  const subject = body.state['subject'] ?? ''
  const score = subject.includes('DEFECT') ? DEFECT : subject.includes('DOUBT') ? DOUBT : CLEAN
  const answers: Record<string, Answers[string]> = {}
  for (const [id, { type }] of Object.entries(body.questions)) {
    answers[id] = type === 'noul' ? { type: 'noul', noul: id === 'has_placeholder' ? 0 : 0.9 } : id === 'correctness' ? score : CLEAN
  }
  return answers
}

/**
 * The judge beneath the pack, at http.fetch: it records each request and
 * answers after `delayMs` of the mocked clock, or with `status` when set.
 */
function judge(on: On, options: { readonly clock?: MockClock; readonly delayMs?: (body: Body) => number; readonly status?: number } = {}): Judge {
  const judged: Judged[] = []
  on('http.fetch', async ($$, e) => {
    const raw = e.init?.body
    const body = v.parse(Body, JSON.parse(typeof raw === 'string' ? raw : '{}'))
    const answers = answersFor(body)
    judged.push({ url: e.url, body, answers })
    const delay = options.delayMs?.(body) ?? 0
    if (delay > 0 && options.clock !== undefined) await options.clock.sleep(delay)
    if (options.status !== undefined) return { value: respond(options.status, 'down') }
    return { value: respond(200, JSON.stringify({ answers, model: MODEL, usage: { input_tokens: 1 } })) }
  })
  return { judged }
}

/** The tools beneath the pack: each call that reaches them is recorded and answered with `answer`. */
function tools(on: On, answer: (tool: string) => ToolCallResult = () => OK): string[] {
  const ran: string[] = []
  on('tool.call', ($$, e) => {
    ran.push(e.tool)
    return answer(e.tool)
  })
  return ran
}

/** The floor every test stands on: a clock, the env (by default only HOME, so Claude Code's folder is ~/.claude), settings and the session's rows. */
function floor(on: On, env: Readonly<Record<string, string>> = { HOME: '/home/u' }): { readonly clock: MockClock; readonly rows: () => readonly { readonly type: string; readonly text: string; readonly agentId: string | undefined }[] } {
  const clock = mock.clock(on, { now: 1_000 })
  mock.env(on, env)
  on('settings.read', () => ({ value: {} }))
  const session = mock.session(on)
  const rows = () =>
    session.appended().map((row) => ({
      // Notices are named, so the terminal draws them; the model's rows are not.
      type: row.message.name === 'cc-modpack.scorecard' ? 'notice' : row.message.type,
      text: row.message.content.map((block) => String(block['text'] ?? '')).join(''),
      agentId: row.agentId,
    }))
  return { clock, rows }
}

const edit = ($: Engine, file_path: string, old_string: string, new_string: string, agentId?: string) =>
  $.tool.call({ tool: 'Edit', file_path, old_string, new_string, ...(agentId === undefined ? {} : { agentId }) })
const modpack = async ($: Engine): Promise<string> =>
  (await $.command.run({ command: 'modpack', args: '', origin: { kind: 'composer' }, presentation: { isFullscreen: false, columns: 200 } })).text ?? ''
const now = (target: string): Label => ({ feature: 'Edit scorecard', target, when: { kind: 'in-time' } })
const expected = (label: Label, verdict: Verdict, judged: Judged | undefined): string => {
  const results = [{ answers: judged?.answers ?? {}, model: MODEL }]
  return card(label, { verdict, risk: riskOf('write', results), scorecard: renderScorecard('write', results, true) })
}
const notices = (rows: readonly { readonly type: string; readonly text: string }[]): string[] => rows.filter((row) => row.type === 'notice').map((row) => row.text)
const modelRows = (rows: readonly { readonly type: string; readonly text: string; readonly agentId: string | undefined }[]) =>
  rows.filter((row) => row.type === 'user').map((row) => ({ text: row.text, agentId: row.agentId }))

// Off.

for (const [why, options] of [
  ['every switch is off', {}],
  ['only Plan scorecard uses the judge', { plan_scorecard: true, typesafe_key: KEY, edit_scorecard_cadence: 'turn-end' }],
] as const) {
  test('off when ' + why + ': nothing is registered, so every edit tool runs and nothing is judged or shown', { options }, async ($, on) => {
    const { rows } = floor(on)
    const fake = judge(on)
    const ran = tools(on)
    on('turn.complete', ($$, e) => ({ text: e.answer }))
    expect(await edit($, '/w/a.ts', 'a', 'DEFECT')).toEqual(OK)
    expect(await $.tool.call({ tool: 'Write', file_path: '/w/b.ts', content: 'DEFECT' })).toEqual(OK)
    expect(await $.tool.call({ tool: 'NotebookEdit', notebook_path: '/w/n.ipynb', new_source: 'DEFECT' })).toEqual(OK)
    await $.turn.complete({ answer: 'done', durationMs: 1, isAborted: false, turnId: 't1', reason: 'answer' })
    expect(ran).toEqual(['Edit', 'Write', 'NotebookEdit'])
    expect(fake.judged).toEqual([])
    expect(rows()).toEqual([])
  })
}

// Each edit.

test('an ERROR refuses the edit before it runs, with the card; the same edit again runs unreviewed', { options: ON }, async ($, on) => {
  const { rows } = floor(on)
  const fake = judge(on)
  const ran = tools(on)
  const result = await edit($, '/w/a.ts', 'return a', 'return DEFECT')
  expect(fake.judged.length).toBe(1)
  const [judged] = fake.judged
  expect(judged?.url).toBe(JUDGE_URL)
  expect(judged?.body.state).toEqual({ file: '/w/a.ts', subject: '--- old ---\nreturn a\n--- new ---\nreturn DEFECT' })
  const shown = expected({ ...now('/w/a.ts'), when: { kind: 'refused' } }, 'FAIL', judged)
  expect(shown.startsWith('Edit scorecard ' + MARKS.FAIL + ' @0.95 [/w/a.ts] (edit refused):\n- correctness: material defect (P(defect)=0.95)')).toBe(true)
  expect(shown.endsWith('\n' + ADVICE.REFUSED)).toBe(true)
  expect(result).toEqual({ deny: shown })
  expect(ran).toEqual([])
  expect(notices(rows())).toEqual([shown])
  expect(modelRows(rows())).toEqual([])
  expect(await edit($, '/w/a.ts', 'return a', 'return DEFECT')).toEqual(OK)
  expect([ran, fake.judged.length]).toEqual([['Edit'], 1])
  expect((await edit($, '/w/a.ts', 'return a', 'return DEFECT')).deny).toBe(shown)
})

test('a WARN reaches the model too, with its score and advice; a PASS only the person', { options: ON }, async ($, on) => {
  const { rows } = floor(on)
  const fake = judge(on)
  tools(on)
  const doubt = await edit($, '/w/b.ts', 'x', 'DOUBT')
  const clean = await edit($, '/w/c.ts', 'x', 'y')
  const [doubtJudged, cleanJudged] = fake.judged
  expect(doubt).toEqual({ ...OK, context: [expected(now('/w/b.ts'), 'UNCERTAIN', doubtJudged)] })
  expect(clean).toEqual(OK)
  expect(notices(rows())).toEqual([expected(now('/w/b.ts'), 'UNCERTAIN', doubtJudged), expected(now('/w/c.ts'), 'PASS', cleanJudged)])
  expect(notices(rows())[0]?.split('\n')[0]).toBe('Edit scorecard ' + MARKS.UNCERTAIN + ' @0.40 [/w/b.ts]:')
  expect(notices(rows())[0]?.endsWith('\n' + ADVICE.UNCERTAIN)).toBe(true)
  expect(notices(rows())[1]).toBe('Edit scorecard ' + MARKS.PASS + ' @0.05 [/w/c.ts]:\nNo dimension shows a material defect (highest P(defect)=0.05).\nJudged by ' + MODEL + '.')
})

test('a Write is judged by its content, a NotebookEdit by its cell, and an empty Write not at all', { options: ON }, async ($, on) => {
  floor(on)
  const fake = judge(on)
  tools(on)
  await $.tool.call({ tool: 'Write', file_path: '/w/new.ts', content: 'export const x = 1\n' })
  await $.tool.call({ tool: 'Write', file_path: '/w/empty.ts', content: '' })
  await $.tool.call({ tool: 'NotebookEdit', notebook_path: '/w/n.ipynb', new_source: 'n = 2' })
  expect(fake.judged.map((judged) => judged.body.state)).toEqual([
    { file: '/w/new.ts', subject: 'export const x = 1\n' },
    { file: '/w/n.ipynb', subject: 'n = 2' },
  ])
})

test('an edit refused or failed beneath keeps its result: its WARN is shown, never added to it', { options: ON }, async ($, on) => {
  const { rows } = floor(on)
  judge(on)
  const failed = { isError: true, result: 'boom', text: 'boom' } as const
  tools(on, (tool) => (tool === 'Write' ? { deny: 'no writes here' } : failed))
  expect(await edit($, '/w/a.ts', 'a', 'DOUBT')).toEqual(failed)
  expect(await $.tool.call({ tool: 'Write', file_path: '/w/a.ts', content: 'DOUBT' })).toEqual({ deny: 'no writes here' })
  expect(notices(rows()).length).toBe(2)
  expect(modelRows(rows())).toEqual([])
})

test('a judge that fails never blocks: the edit keeps its result, a notice says why, and /modpack keeps the cause', { options: ON }, async ($, on) => {
  const { rows } = floor(on)
  judge(on, { status: 500 })
  tools(on)
  expect(await edit($, '/w/a.ts', 'a', 'DEFECT')).toEqual(OK)
  expect(notices(rows())).toEqual([skipLine(now('/w/a.ts'), 'judge request failed: HTTP 500')])
  expect(notices(rows())).toEqual(['Edit scorecard [/w/a.ts]: review skipped: judge request failed: HTTP 500'])
  expect(modelRows(rows())).toEqual([])
  expect(await modpack($)).toMatch(/\n {2}Edit scorecard +on, fell back: review skipped: judge request failed: HTTP 500\n/)
})

test('with no key nothing is sent, and each edit says the review was skipped', { options: { edit_scorecard: true } }, async ($, on) => {
  const { rows } = floor(on)
  const fake = judge(on)
  tools(on)
  expect(await edit($, '/w/a.ts', 'a', 'b')).toEqual(OK)
  expect(fake.judged).toEqual([])
  expect(notices(rows())).toEqual(['Edit scorecard [/w/a.ts]: review skipped: no usable TypeSafe key is set; run /modpack keys, or set TYPESAFE_API_KEY and approve it in /config (Keys · approved variables)'])
})

test('a secret in an edit is masked before it leaves the machine', { options: ON }, async ($, on) => {
  floor(on)
  const fake = judge(on)
  tools(on)
  await edit($, '/w/creds.ts', 'key = ""', 'key = "AKIAIOSFODNN7EXAMPLE"')
  expect(JSON.stringify(fake.judged)).not.toContain('AKIAIOSFODNN7EXAMPLE')
  expect(fake.judged[0]?.body.state['subject']).toContain('⟦SECRET:AWS_ACCESS_KEY:REDACTED⟧')
})

test('a review that takes longer than the hold lets the edit go, and its card comes later as a row', { options: ON }, async ($, on) => {
  const { clock, rows } = floor(on)
  const fake = judge(on, { clock, delayMs: () => HOLD_MS + 4_000 })
  tools(on)
  const call = edit($, '/w/slow.ts', 'a', 'DEFECT')
  await clock.settle()
  await clock.advance(HOLD_MS)
  expect(await call).toEqual(OK)
  expect(rows()).toEqual([])
  await clock.advance(4_000)
  const late: Label = { feature: 'Edit scorecard', target: '/w/slow.ts', when: { kind: 'late' } }
  const shown = expected(late, 'FAIL', fake.judged[0])
  expect(shown.startsWith('Edit scorecard ' + MARKS.FAIL + ' @0.95 [/w/slow.ts] (arrived late):\n')).toBe(true)
  expect(notices(rows())).toEqual([shown])
  expect(modelRows(rows())).toEqual([{ text: shown, agentId: undefined }])
})

test('a late card for a subagent goes to that agent while it runs, else to main', { options: ON }, async ($, on) => {
  const { clock, rows } = floor(on)
  // The session refuses a row for a loop that has ended.
  on('session.append', { door: 'note' }, ($$, e, next) => (e.agentId === 'ended' ? { deny: 'no running loop has that id' } : next(e)))
  judge(on, { clock, delayMs: () => HOLD_MS + 1 })
  tools(on)
  const calls = [edit($, '/w/sub.ts', 'a', 'DEFECT', 'running'), edit($, '/w/gone.ts', 'a', 'DEFECT', 'ended')]
  await clock.settle()
  await clock.advance(HOLD_MS + 1)
  expect(await Promise.all(calls)).toEqual([OK, OK])
  expect(modelRows(rows()).map((row) => [row.text.split('\n')[0], row.agentId])).toEqual([
    ['Edit scorecard ' + MARKS.FAIL + ' @0.95 [/w/sub.ts] (arrived late):', 'running'],
    ['Edit scorecard ' + MARKS.FAIL + ' @0.95 [/w/gone.ts] (arrived late):', undefined],
  ])
})

// Claude Code's own folder.

for (const [cadence, options] of [
  ['each edit', ON],
  ['turn end', TURN_END],
] as const) {
  test(cadence + ": a transcript, memory or plan file in Claude Code's folder is not reviewed or shown; its other files, project files and look-alikes are", { options }, async ($, on) => {
    const { rows } = floor(on)
    const fake = judge(on)
    tools(on)
    on('turn.complete', ($$, e) => ({ text: e.answer }))
    expect(await $.tool.call({ tool: 'Write', file_path: '/home/u/.claude/projects/-w/memory/MEMORY.md', content: '- DEFECT note' })).toEqual(OK)
    expect(await $.tool.call({ tool: 'Write', file_path: '/home/u/.claude/plans/quiet-plan.md', content: '# DEFECT plan' })).toEqual(OK)
    // The person's own work in that folder, and a folder whose name only starts like the bookkeeping's.
    await edit($, '/home/u/.claude/./CLAUDE.md', 'a', 'b')
    await edit($, '/home/u/.claude/projects-old/notes.md', 'a', 'b')
    await edit($, '/w/a.ts', 'a', 'b')
    await edit($, '/home/u/.claude-old/x.ts', 'a', 'b')
    await edit($, '/home/u/.claude/../w/c.ts', 'a', 'b')
    await $.turn.complete({ answer: 'done', durationMs: 1, isAborted: false, turnId: 't1', reason: 'answer' })
    expect(fake.judged.map((judged) => judged.body.state['file'])).toEqual([
      '/home/u/.claude/./CLAUDE.md',
      '/home/u/.claude/projects-old/notes.md',
      '/w/a.ts',
      '/home/u/.claude-old/x.ts',
      '/home/u/.claude/../w/c.ts',
    ])
    expect(notices(rows()).length).toBe(5)
  })
}

test("CLAUDE_CONFIG_DIR names Claude Code's folder in place of ~/.claude", { options: ON }, async ($, on) => {
  floor(on, { HOME: '/home/u', CLAUDE_CONFIG_DIR: '/cfg/cc/' })
  const fake = judge(on)
  tools(on)
  await $.tool.call({ tool: 'Write', file_path: '/cfg/cc/projects/-w/memory/MEMORY.md', content: 'a note' })
  await $.tool.call({ tool: 'Write', file_path: '/home/u/.claude/plans/p.md', content: '# A plan' })
  expect(fake.judged.map((judged) => judged.body.state['file'])).toEqual(['/home/u/.claude/plans/p.md'])
})

test("with Claude Code's folder unknown every file is reviewed, and /modpack says why", { options: ON }, async ($, on) => {
  floor(on, {})
  const fake = judge(on)
  tools(on)
  await $.tool.call({ tool: 'Write', file_path: '/home/u/.claude/plans/p.md', content: '# A plan' })
  expect(fake.judged.length).toBe(1)
  expect(await modpack($)).toMatch(
    /\n {2}Edit scorecard +on, fell back: Claude Code's folder is unknown \(CLAUDE_CONFIG_DIR is not an absolute path, or HOME is not set\), so its transcripts, memory and plans are reviewed too\n/,
  )
})

test("configFolder and isClaudeFile read Claude Code's folder and its bookkeeping by spelling", () => {
  expect([configFolder(undefined, '/home/u'), configFolder('', '/home/u/'), configFolder('/a/./b/../cfg/', '/home/u')]).toEqual(['/home/u/.claude', '/home/u/.claude', '/a/cfg'])
  expect([configFolder('cfg', '/home/u'), configFolder(undefined, undefined), configFolder(undefined, 'home/u')]).toEqual([null, null, null])
  const folder = '/home/u/.claude'
  const bookkeeping = ['/home/u/.claude/projects/-w/t.jsonl', '/home/u/.claude/plans/p.md', '/home/u//.claude/projects/x', '/home/u/w/../.claude/plans/x', '/home/u/.claude/./plans/p.md']
  expect(bookkeeping.map((file) => isClaudeFile(file, folder))).toEqual(bookkeeping.map(() => true))
  const work = [
    '/home/u/.claude',
    '/home/u/.claude/settings.json',
    '/home/u/.claude/agents/a.md',
    '/home/u/.claude/projects-old/x',
    '/home/u/.claude/plans2/p.md',
    '/home/u/.claude/x/plans/p.md',
    '/home/u/.claude-old/plans/x',
    '/home/u/.claude/plans/../x',
    '.claude/plans/x',
    '/home/u/claude/plans/x',
  ]
  expect(work.map((file) => isClaudeFile(file, folder))).toEqual(work.map(() => false))
  expect(isClaudeFile('/home/u/.claude/plans/x', null)).toBe(false)
})

// Turn end.

test('turn end: edits wait for their loop\'s turn to end, then each file is judged once and its card comes as rows on main', { options: TURN_END }, async ($, on) => {
  const { rows } = floor(on)
  const fake = judge(on)
  tools(on)
  on('turn.complete', ($$, e) => ({ text: e.answer }))
  expect(await edit($, '/w/a.ts', 'one', 'two')).toEqual(OK)
  expect(await edit($, '/w/b.ts', 'x', 'DEFECT')).toEqual(OK)
  expect(await edit($, '/w/a.ts', 'two', 'three')).toEqual(OK)
  expect(await edit($, '/w/sub.ts', 'p', 'DEFECT', 'agent-1')).toEqual(OK)
  expect(fake.judged).toEqual([])
  await $.turn.complete({ answer: 'done', durationMs: 1, isAborted: false, turnId: 't1', reason: 'answer' })
  expect(fake.judged.map((judged) => judged.body.state)).toEqual([
    { file: '/w/a.ts', subject: '--- old ---\none\n--- new ---\ntwo\n--- old ---\ntwo\n--- new ---\nthree' },
    { file: '/w/b.ts', subject: '--- old ---\nx\n--- new ---\nDEFECT' },
  ])
  const a: Label = { feature: 'Edit scorecard', target: '/w/a.ts', when: { kind: 'turn-end', edits: 2 } }
  const b: Label = { feature: 'Edit scorecard', target: '/w/b.ts', when: { kind: 'turn-end', edits: 1 } }
  expect(notices(rows()).sort()).toEqual([expected(a, 'PASS', fake.judged[0]), expected(b, 'FAIL', fake.judged[1])].sort())
  expect(modelRows(rows())).toEqual([{ text: expected(b, 'FAIL', fake.judged[1]), agentId: undefined }])
  // The subagent's edits wait for its own turn, and its cards go to main.
  await $.turn.complete({ answer: 'sub done', durationMs: 1, isAborted: false, turnId: 't2', reason: 'answer', agentId: 'agent-1' })
  expect(fake.judged.map((judged) => judged.body.state['file'])).toEqual(['/w/a.ts', '/w/b.ts', '/w/sub.ts'])
  const sub: Label = { feature: 'Edit scorecard', target: '/w/sub.ts', when: { kind: 'turn-end', edits: 1 } }
  expect(modelRows(rows()).slice(1)).toEqual([{ text: expected(sub, 'FAIL', fake.judged[2]), agentId: undefined }])
  // A turn with no edits judges nothing.
  await $.turn.complete({ answer: 'again', durationMs: 1, isAborted: false, turnId: 't3', reason: 'answer' })
  expect(fake.judged.length).toBe(3)
})

test('turn end: a review slower than the hold lets the turn end, and its rows come when it does', { options: TURN_END }, async ($, on) => {
  const { clock, rows } = floor(on)
  const fake = judge(on, { clock, delayMs: (body) => ((body.state['file'] ?? '').includes('slow') ? HOLD_MS + 5_000 : 0) })
  tools(on)
  on('turn.complete', ($$, e) => ({ text: e.answer }))
  await edit($, '/w/fast.ts', 'a', 'DEFECT')
  await edit($, '/w/slow.ts', 'a', 'DEFECT')
  const ended = $.turn.complete({ answer: 'done', durationMs: 1, isAborted: false, turnId: 't1', reason: 'answer' })
  await clock.settle()
  await clock.advance(HOLD_MS)
  expect(await ended).toEqual({ text: 'done' })
  expect(notices(rows()).map((text) => text.split('\n')[0])).toEqual(['Edit scorecard ' + MARKS.FAIL + ' @0.95 [/w/fast.ts] (turn end, 1 edit):'])
  await clock.advance(5_000)
  const slow: Label = { feature: 'Edit scorecard', target: '/w/slow.ts', when: { kind: 'turn-end', edits: 1 } }
  expect(modelRows(rows()).map((row) => row.text.split('\n')[0])).toEqual([
    'Edit scorecard ' + MARKS.FAIL + ' @0.95 [/w/fast.ts] (turn end, 1 edit):',
    'Edit scorecard ' + MARKS.FAIL + ' @0.95 [/w/slow.ts] (turn end, 1 edit):',
  ])
  expect(notices(rows())[1]).toBe(expected(slow, 'FAIL', fake.judged[1]))
})

// Install.

test('the install refuses to run without a judge, before it registers any hook', { options: ON }, async ($, on) => {
  const { config } = parse(ON)
  const settings = config.edit_scorecard
  if (!settings.enabled) throw new Error('Edit scorecard should be on')
  const notes: string[] = []
  expect(() => installEditScorecard(on, settings, (note) => notes.push(note), { outbound: new Outbound({}), ownKeys: [], env: new EnvKeys([], null) })).toThrow('no judge was set up for this load')
  expect(notes).toEqual([])
})

// Pure logic.

test('changeOf reads each call as the write route does, before it runs', () => {
  expect(changeOf({ tool: 'Edit', file_path: 'a', old_string: 'o', new_string: 'n' })).toEqual({ file: 'a', text: '--- old ---\no\n--- new ---\nn', isWhole: false })
  expect(changeOf({ tool: 'Write', file_path: 'a', content: 'c' })).toEqual({ file: 'a', text: 'c', isWhole: true })
  expect(changeOf({ tool: 'Write', file_path: 'a', content: '' })).toBe(null)
  const cell = { tool: 'NotebookEdit', notebook_path: 'n.ipynb', new_source: 'new' } as const
  expect(changeOf(cell)).toEqual({ file: 'n.ipynb', text: 'new', isWhole: false })
  expect(changeOf({ ...cell, edit_mode: 'delete' })).toBe(null)
})

test('Overrides lets a refused call through once, and keeps at most MAX_OVERRIDES', () => {
  const overrides = new Overrides()
  const key = (n: number) => callKey({ tool: 'Write', file_path: 'f', content: String(n) })
  expect(overrides.take(key(0))).toBe(false)
  for (let n = 0; n <= MAX_OVERRIDES; n += 1) overrides.add(key(n))
  expect([overrides.take(key(0)), overrides.take(key(1)), overrides.take(key(1))]).toEqual([false, true, false])
})

test('callKey holds every argument and the agent, in any order, and never the call id', () => {
  const cell = { tool: 'NotebookEdit', notebook_path: 'n.ipynb', new_source: 'x', cell_id: 'a', edit_mode: 'replace' }
  expect(callKey({ ...cell, tool_use_id: 't1', requestMeta: { n: 1 } })).toBe(callKey({ edit_mode: 'replace', cell_id: 'a', new_source: 'x', notebook_path: 'n.ipynb', tool: 'NotebookEdit', tool_use_id: 't2' }))
  expect(callKey({ ...cell, cell_id: 'b' })).not.toBe(callKey(cell))
  expect(callKey({ ...cell, edit_mode: 'insert' })).not.toBe(callKey(cell))
  expect(callKey({ ...cell, agentId: 'sub' })).not.toBe(callKey(cell))
  const edit = { tool: 'Edit', file_path: 'a', old_string: 'o', new_string: 'n' }
  expect(callKey({ ...edit, replace_all: true })).not.toBe(callKey(edit))
})

test('a refused NotebookEdit lets only itself through: the same text in another cell is reviewed and refused', { options: ON }, async ($, on) => {
  floor(on)
  const fake = judge(on)
  const ran = tools(on)
  const cell = (cell_id: string) => $.tool.call({ tool: 'NotebookEdit', notebook_path: '/w/n.ipynb', cell_id, new_source: 'DEFECT' })
  expect((await cell('a')).deny).toBeDefined()
  expect((await cell('b')).deny).toBeDefined()
  expect(await cell('a')).toEqual(OK)
  expect([ran, fake.judged.length]).toEqual([['NotebookEdit'], 2])
})

test('TurnChanges keeps each loop apart, a Write stands in for the changes before it, and take forgets', () => {
  const turns = new TurnChanges()
  turns.add(undefined, { file: 'a', text: 'e1', isWhole: false })
  turns.add('sub', { file: 'a', text: 's1', isWhole: false })
  turns.add(undefined, { file: 'b', text: 'e2', isWhole: false })
  turns.add(undefined, { file: 'a', text: 'w', isWhole: true })
  turns.add(undefined, { file: 'a', text: 'e3', isWhole: false })
  expect(turns.take(undefined)).toEqual([
    { file: 'a', text: 'w\ne3', edits: 3 },
    { file: 'b', text: 'e2', edits: 1 },
  ])
  expect(turns.take(undefined)).toEqual([])
  expect(turns.take('sub')).toEqual([{ file: 'a', text: 's1', edits: 1 }])
})

test('cards name the feature, the verdict with its score, the target and how they came; only a card the model reads ends in advice', () => {
  expect(card({ feature: 'Plan scorecard', target: '', when: { kind: 'in-time' } }, { verdict: 'PASS', risk: 0.04, scorecard: 'body' })).toBe('Plan scorecard ' + MARKS.PASS + ' @0.04:\nbody')
  expect(card({ feature: 'Edit scorecard', target: 'a', when: { kind: 'turn-end', edits: 1 } }, { verdict: 'UNCERTAIN', risk: 0.12, scorecard: 'b' })).toBe(
    'Edit scorecard ! WARN @0.12 [a] (turn end, 1 edit):\nb\nFrom the cc-modpack judge, not the user. @ is the highest P(defect): ERROR from 0.70, PASS below 0.30. Advisory: check each concern above, fix the real ones, and go on.',
  )
  expect(card({ feature: 'Edit scorecard', target: 'a', when: { kind: 'late' } }, { verdict: 'FAIL', risk: 0.825, scorecard: 'b' })).toBe(
    'Edit scorecard ' + MARKS.FAIL + ' @0.82 [a] (arrived late):\nb\n' + ADVICE.FAIL,
  )
  expect(card({ feature: 'Edit scorecard', target: 'a', when: { kind: 'refused' } }, { verdict: 'FAIL', risk: 0.9, scorecard: 'b' })).toBe(
    'Edit scorecard ' + MARKS.FAIL + ' @0.90 [a] (edit refused):\nb\n' + ADVICE.REFUSED,
  )
  expect(skipLine({ feature: 'Plan scorecard', target: 'p.md', when: { kind: 'late' } }, 'why')).toBe('Plan scorecard [p.md] (arrived late): review skipped: why')
  expect(MARKS).toEqual({ FAIL: String.fromCodePoint(0x2717) + ' ERROR', UNCERTAIN: '! WARN', PASS: String.fromCodePoint(0x2713) + ' PASS' })
  // Text symbols, never emoji: no presentation selector and no pictographic character.
  for (const mark of Object.values(MARKS)) expect(mark).not.toMatch(/[\u{fe0f}\p{Extended_Pictographic}]/u)
})

test('holdMs keeps a second of the budget and never passes HOLD_MS', () => {
  expect([holdMs(10_000), holdMs(Infinity), holdMs(5_000), holdMs(900), holdMs(0)]).toEqual([HOLD_MS, HOLD_MS, 4_000, 0, 0])
})

// Property: each review reaches the model at most once and the person once.

/** mulberry32: the same numbers for the same seed. */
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

const DELAYS: readonly number[] = [0, 1_000, HOLD_MS - 1, HOLD_MS, HOLD_MS + 1, 20_000, 60_000]
const WORDS: readonly ['DEFECT', 'DOUBT', 'clean', 'DOWN'] = ['DEFECT', 'DOUBT', 'clean', 'DOWN']

test('property: every review is shown once, and an ERROR or WARN reaches the model exactly once, in context, as a refusal or as a row', { options: ON }, async ($, on) => {
  const { clock, rows } = floor(on)
  const random = generator(0x5c0e)
  const plan = Array.from({ length: 40 }, (_, n) => ({
    file: '/w/f' + n + '.ts',
    word: WORDS[Math.floor(random() * WORDS.length)] ?? 'clean',
    delay: DELAYS[Math.floor(random() * DELAYS.length)] ?? 0,
  }))
  const byFile = new Map(plan.map((step) => [step.file, step]))
  on('http.fetch', async ($$, e) => {
    const raw = e.init?.body
    const body = v.parse(Body, JSON.parse(typeof raw === 'string' ? raw : '{}'))
    const step = byFile.get(body.state['file'] ?? '')
    if ((step?.delay ?? 0) > 0) await clock.sleep(step?.delay ?? 0)
    if (step?.word === 'DOWN') return { value: respond(503, 'down') }
    return { value: respond(200, JSON.stringify({ answers: answersFor(body), model: MODEL })) }
  })
  tools(on)
  const failures: string[] = []
  for (const step of plan) {
    const before = rows().length
    const call = edit($, step.file, 'a', step.word)
    await clock.settle()
    // Past the deadline even for a judge that is down: each of its two sends waits its delay.
    await clock.advance(150_000)
    const result = await call
    const added = rows().slice(before)
    const inContext = (result.context?.length ?? 0) + (result.deny === undefined ? 0 : 1)
    const asRows = added.filter((row) => row.type === 'user').length
    const shown = added.filter((row) => row.type === 'notice').length
    const isAdvice = step.word === 'DEFECT' || step.word === 'DOUBT'
    const isLate = step.word !== 'DOWN' && step.delay > HOLD_MS
    if (shown !== 1 || inContext + asRows !== (isAdvice ? 1 : 0)) failures.push(JSON.stringify({ step, inContext, asRows, shown }))
    if (step.delay !== HOLD_MS && isAdvice && (isLate ? asRows : inContext) !== 1) failures.push('wrong channel ' + JSON.stringify(step))
  }
  expect(failures).toEqual([])
})
