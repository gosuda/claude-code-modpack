import type { HttpResponse, On } from 'claude-code'
import { expect, mock, test, type Engine, type MockClock } from 'claude-code/testing'
import { renderScorecard, riskOf, type Answers } from '../hooks/core/judge.lib'
import { card, HOLD_MS, MARKS, type Label } from '../hooks/features/edit-scorecard.lib'
import { isPlanFile, planSource } from '../hooks/features/plan-scorecard.lib'
import * as v from '../hooks/vendor/valibot/index.mjs'

const KEY = 'ts-test-key-0123456789abcdef'
const ON = { plan_scorecard: true, typesafe_key: KEY } as const
const MODEL = 'jev-1.14.0'
const HOME = '/home/u'
const PLANS = HOME + '/.claude/plans'
const PLAN = '# Plan\n\n1. Add the parser.\n2. Test it.\n'

const CLEAN = { type: 'score', probabilities: { '0': 0.05, '1': 0.05, '2': 0.9 } } as const
const DEFECT = { type: 'score', probabilities: { '0': 0.95, '1': 0.03, '2': 0.02 } } as const

const Body = v.object({
  model: v.string(),
  state: v.record(v.string(), v.string()),
  questions: v.record(v.string(), v.looseObject({ type: v.picklist(['noul', 'score']) })),
})
type Body = v.InferOutput<typeof Body>
type Judged = { readonly body: Body; readonly answers: Answers }

const respond = (status: number, text: string): HttpResponse => ({ status, ok: status >= 200 && status < 300, headers: {}, text })

/** The judge beneath the pack: a defect on design for a plan that says DEFECT, else clean, after `delayMs` of the mocked clock. */
function judge(on: On, clock: MockClock, options: { readonly delayMs?: number; readonly status?: number } = {}): Judged[] {
  const judged: Judged[] = []
  on('http.fetch', async ($$, e) => {
    const raw = e.init?.body
    const body = v.parse(Body, JSON.parse(typeof raw === 'string' ? raw : '{}'))
    const isDefect = (body.state['subject'] ?? '').includes('DEFECT')
    const answers: Record<string, Answers[string]> = {}
    for (const id of Object.keys(body.questions)) answers[id] = id === 'design' && isDefect ? DEFECT : CLEAN
    judged.push({ body, answers })
    if (options.delayMs !== undefined) await clock.sleep(options.delayMs)
    if (options.status !== undefined) return { value: respond(options.status, 'down') }
    return { value: respond(200, JSON.stringify({ answers, model: MODEL })) }
  })
  return judged
}

/** The floor: a clock, HOME, settings, the session's rows, and ExitPlanMode answering `result`. */
function floor(on: On, result: unknown, env: Readonly<Record<string, string>> = { HOME }) {
  const clock = mock.clock(on, { now: 1_000 })
  mock.env(on, env)
  on('settings.read', () => ({ value: {} }))
  const session = mock.session(on)
  on('tool.call', () => ({ result }))
  const rows = () =>
    session.appended().map((row) => ({
      type: row.message.name === 'cc-modpack.scorecard' ? 'notice' : row.message.type,
      text: row.message.content.map((block) => String(block['text'] ?? '')).join(''),
      agentId: row.agentId,
    }))
  return { clock, rows }
}

/** A file system: the real path of each path (a link maps elsewhere), and the files' text. */
function files(on: On, realPaths: Readonly<Record<string, string>>, texts: Readonly<Record<string, string>>): string[] {
  const read: string[] = []
  on('fs.stat', ($$, e) => {
    const real = realPaths[e.path]
    return real === undefined ? { deny: 'stat ' + e.path + ' failed: ENOENT' } : { value: { kind: 'file', size: 1, mtimeMs: 1, isLink: real !== e.path, realPath: real } }
  })
  on('fs.read', ($$, e) => {
    read.push(e.path)
    const text = texts[e.path]
    return text === undefined ? { deny: 'ENOENT: ' + e.path } : { value: text }
  })
  return read
}

const exitPlan = ($: Engine, agentId?: string) => $.tool.call({ tool: 'ExitPlanMode', ...(agentId === undefined ? {} : { agentId }) })
const result = (plan: string | null, filePath?: string) => ({ plan, isAgent: false, ...(filePath === undefined ? {} : { filePath }) })
const label = (target: string): Label => ({ feature: 'Plan scorecard', target, when: { kind: 'in-time' } })
const modpack = async ($: Engine): Promise<string> =>
  (await $.command.run({ command: 'modpack', args: '', origin: { kind: 'composer' }, presentation: { isFullscreen: false, columns: 200 } })).text ?? ''

test('off: an approved plan is not judged', { options: { edit_scorecard: true, typesafe_key: KEY } }, async ($, on) => {
  const { clock, rows } = floor(on, result('DEFECT plan', PLANS + '/p.md'))
  const judged = judge(on, clock)
  expect(await exitPlan($)).toEqual({ result: result('DEFECT plan', PLANS + '/p.md') })
  expect(judged).toEqual([])
  expect(rows()).toEqual([])
})

test("a FAIL plan's card is advice for the next step, as the call's context; the person sees every verdict", { options: ON }, async ($, on) => {
  const { clock, rows } = floor(on, result('DEFECT: rewrite everything', PLANS + '/p.md'))
  const judged = judge(on, clock)
  const answered = await exitPlan($)
  // The plan route's state is the subject alone, and the plan text is not read from disk.
  expect(judged.map((sent) => sent.body.state)).toEqual([{ subject: 'DEFECT: rewrite everything' }])
  const results = [{ answers: judged[0]?.answers ?? {}, model: MODEL }]
  const shown = card(label(PLANS + '/p.md'), { verdict: 'FAIL', risk: riskOf('plan', results), scorecard: renderScorecard('plan', results, true) })
  expect(shown.startsWith('Plan scorecard ' + MARKS.FAIL + ' @')).toBe(true)
  expect(shown).toContain(' [' + PLANS + '/p.md]:\n- design: material defect')
  expect(answered).toEqual({ result: result('DEFECT: rewrite everything', PLANS + '/p.md'), context: [shown] })
  expect(rows()).toEqual([{ type: 'notice', text: shown, agentId: undefined }])
})

test('a PASS plan adds no context; a plan with no path names none', { options: ON }, async ($, on) => {
  const { clock, rows } = floor(on, result(PLAN))
  const judged = judge(on, clock)
  expect(await exitPlan($)).toEqual({ result: result(PLAN) })
  expect(rows().map((row) => row.text.split('\n')[0])).toEqual([expect.stringMatching(/^Plan scorecard ✓ PASS @0\.\d\d:$/)])
  expect(judged.length).toBe(1)
})

test('with no plan text, the plan is read from its file in ~/.claude/plans', { options: ON }, async ($, on) => {
  const { clock } = floor(on, result(null, PLANS + '/p.md'))
  const read = files(on, { [PLANS]: PLANS, [PLANS + '/p.md']: PLANS + '/p.md' }, { [PLANS + '/p.md']: 'DEFECT in the file' })
  const judged = judge(on, clock)
  const answered = await exitPlan($)
  expect(read).toEqual([PLANS + '/p.md'])
  expect(judged.map((sent) => sent.body.state)).toEqual([{ subject: 'DEFECT in the file' }])
  expect(answered.context?.[0]).toMatch(new RegExp('^Plan scorecard ' + MARKS.FAIL + ' @\\d\\.\\d\\d \\[' + PLANS + '/p\\.md\\]:'))
})

test('the plans folder may itself be a link: both sides compare as real paths', { options: ON }, async ($, on) => {
  const { clock } = floor(on, result(null, PLANS + '/p.md'))
  const real = '/data/plans'
  const read = files(on, { [PLANS]: real, [PLANS + '/p.md']: real + '/p.md' }, { [real + '/p.md']: PLAN })
  const judged = judge(on, clock)
  await exitPlan($)
  expect(read).toEqual([real + '/p.md'])
  expect(judged.length).toBe(1)
})

for (const [why, path, realPaths] of [
  ['outside the plans folder', '/etc/passwd', { '/etc/passwd': '/etc/passwd' }],
  ['in a look-alike folder', HOME + '/.claude/plans2/p.md', { [HOME + '/.claude/plans2/p.md']: HOME + '/.claude/plans2/p.md' }],
  ['not a .md file', PLANS + '/p.txt', { [PLANS + '/p.txt']: PLANS + '/p.txt' }],
  ['a link that leads out', PLANS + '/p.md', { [PLANS + '/p.md']: '/etc/secrets.md' }],
  ['a climb out with ..', PLANS + '/../../.ssh/id.md', { [PLANS + '/../../.ssh/id.md']: HOME + '/.ssh/id.md' }],
  ['a path that leads nowhere', PLANS + '/gone.md', {}],
] as const) {
  test('a plan file ' + why + ' is never read or sent, and /modpack says why', { options: ON }, async ($, on) => {
    const { clock, rows } = floor(on, result(null, path))
    const read = files(on, { [PLANS]: PLANS, ...realPaths }, { '/etc/passwd': 'root', '/etc/secrets.md': 's', [PLANS + '/p.txt']: 't', [HOME + '/.ssh/id.md']: 'k' })
    const judged = judge(on, clock)
    expect(await exitPlan($)).toEqual({ result: result(null, path) })
    expect(read).toEqual([])
    expect(judged).toEqual([])
    expect(rows()).toEqual([])
    expect(await modpack($)).toMatch(/\n {2}Plan scorecard +on, fell back: a plan went unreviewed: its file is not a \.md file in \/home\/u\/\.claude\/plans\n/)
  })
}

test('without HOME or CLAUDE_CONFIG_DIR, a plan file is not read', { options: ON }, async ($, on) => {
  const { clock } = floor(on, result(null, PLANS + '/p.md'), {})
  const read = files(on, { [PLANS]: PLANS, [PLANS + '/p.md']: PLANS + '/p.md' }, { [PLANS + '/p.md']: PLAN })
  const judged = judge(on, clock)
  await exitPlan($)
  expect([read, judged]).toEqual([[], []])
  expect(await modpack($)).toMatch(/fell back: a plan went unreviewed: Claude Code's folder is unknown \(CLAUDE_CONFIG_DIR is not an absolute path, or HOME is not set\), so its plans folder is too\n/)
})

test("CLAUDE_CONFIG_DIR names the plans folder in place of ~/.claude, as Claude Code's own does", { options: ON }, async ($, on) => {
  const CFG = '/cfg/cc/plans'
  const { clock } = floor(on, result(null, CFG + '/p.md'), { HOME, CLAUDE_CONFIG_DIR: '/cfg/cc/' })
  const read = files(on, { [CFG]: CFG, [CFG + '/p.md']: CFG + '/p.md' }, { [CFG + '/p.md']: PLAN })
  const judged = judge(on, clock)
  await exitPlan($)
  expect(read).toEqual([CFG + '/p.md'])
  expect(judged.length).toBe(1)
})

test('with CLAUDE_CONFIG_DIR set, a file in ~/.claude/plans is not read', { options: ON }, async ($, on) => {
  const { clock } = floor(on, result(null, PLANS + '/p.md'), { HOME, CLAUDE_CONFIG_DIR: '/cfg/cc' })
  const read = files(on, { '/cfg/cc/plans': '/cfg/cc/plans', [PLANS]: PLANS, [PLANS + '/p.md']: PLANS + '/p.md' }, { [PLANS + '/p.md']: PLAN })
  const judged = judge(on, clock)
  await exitPlan($)
  expect([read, judged]).toEqual([[], []])
  expect(await modpack($)).toMatch(/fell back: a plan went unreviewed: its file is not a \.md file in \/cfg\/cc\/plans\n/)
})

test('a result with no plan is not judged, and says so in /modpack', { options: ON }, async ($, on) => {
  const { clock } = floor(on, result(null))
  const judged = judge(on, clock)
  await exitPlan($)
  expect(judged).toEqual([])
  expect(await modpack($)).toMatch(/fell back: a plan went unreviewed: the ExitPlanMode result held no plan\n/)
})

test('a refused ExitPlanMode is not judged', { options: ON }, async ($, on) => {
  const clock = mock.clock(on, { now: 1_000 })
  mock.env(on, { HOME })
  on('tool.call', () => ({ deny: 'the user kept planning' }))
  const judged = judge(on, clock)
  expect(await exitPlan($)).toEqual({ deny: 'the user kept planning' })
  expect(judged).toEqual([])
})

test('an ExitPlanMode result marked as an error is not judged, even when it holds a plan', { options: ON }, async ($, on) => {
  const failed = { isError: true, result: result('DEFECT plan', PLANS + '/p.md'), text: 'plan mode did not end' } as const
  const clock = mock.clock(on, { now: 1_000 })
  mock.env(on, { HOME })
  on('settings.read', () => ({ value: {} }))
  const session = mock.session(on)
  on('tool.call', () => failed)
  const judged = judge(on, clock)
  expect(await exitPlan($)).toEqual(failed)
  expect(judged).toEqual([])
  expect(session.appended()).toEqual([])
})

test('a judge that fails never blocks: the plan goes on, and a notice says why', { options: ON }, async ($, on) => {
  const { clock, rows } = floor(on, result(PLAN, PLANS + '/p.md'))
  judge(on, clock, { status: 503 })
  expect(await exitPlan($)).toEqual({ result: result(PLAN, PLANS + '/p.md') })
  expect(rows()).toEqual([{ type: 'notice', text: 'Plan scorecard [' + PLANS + '/p.md]: review skipped: judge request failed: HTTP 503', agentId: undefined }])
})

test('a review slower than the hold lets the plan go on, and its card comes later as a row', { options: ON }, async ($, on) => {
  const { clock, rows } = floor(on, result('DEFECT plan'))
  judge(on, clock, { delayMs: HOLD_MS + 2_000 })
  const call = exitPlan($, 'planner')
  await clock.settle()
  await clock.advance(HOLD_MS)
  expect(await call).toEqual({ result: result('DEFECT plan') })
  expect(rows()).toEqual([])
  await clock.advance(2_000)
  expect(rows().map((row) => [row.type, row.text.split('\n')[0], row.agentId])).toEqual([
    ['notice', expect.stringMatching(new RegExp('^Plan scorecard ' + MARKS.FAIL + ' @\\d\\.\\d\\d \\(arrived late\\):$')), undefined],
    ['user', expect.stringMatching(new RegExp('^Plan scorecard ' + MARKS.FAIL + ' @\\d\\.\\d\\d \\(arrived late\\):$')), 'planner'],
  ])
})

// Pure logic.

test('planSource takes the plan text first, then the file, and checks the shape', () => {
  expect(planSource({ plan: 'p', filePath: '/f.md' })).toEqual({ kind: 'text', text: 'p', path: '/f.md' })
  expect(planSource({ plan: 'p' })).toEqual({ kind: 'text', text: 'p', path: '' })
  expect(planSource({ plan: '  \n', filePath: '/f.md' })).toEqual({ kind: 'file', path: '/f.md' })
  expect(planSource({ plan: null, filePath: '/f.md' })).toEqual({ kind: 'file', path: '/f.md' })
  expect(planSource({ plan: null, filePath: '' })).toEqual({ kind: 'none', reason: 'the ExitPlanMode result held no plan' })
  expect(planSource({ plan: 7 })).toEqual({ kind: 'none', reason: 'the ExitPlanMode result was not the shape it should be' })
  expect(planSource('saved to: /home/u/.claude/plans/p.md')).toEqual({ kind: 'none', reason: 'the ExitPlanMode result was not the shape it should be' })
})

test('isPlanFile takes a .md file inside the real plans folder only', () => {
  expect(isPlanFile('/p/a.md', '/p')).toBe(true)
  expect(isPlanFile('/p/sub/a.md', '/p/')).toBe(true)
  expect(isPlanFile('/p2/a.md', '/p')).toBe(false)
  expect(isPlanFile('/p.md', '/p')).toBe(false)
  expect(isPlanFile('/p/a.MD', '/p')).toBe(false)
  expect(isPlanFile('/p/a.txt', '/p')).toBe(false)
  expect(isPlanFile('/a.md', '/')).toBe(false)
  expect(isPlanFile('/a.md', '')).toBe(false)
})
