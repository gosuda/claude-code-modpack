import type { HttpInit, HttpResponse, On } from 'claude-code'
import { expect, mock, test, type Engine, type MockClock, type Plugin } from 'claude-code/testing'
import { parse } from '../hooks/core/config'
import { FEATURES } from '../hooks/core/features'
import { gui } from '../hooks/core/gui'
import { hiddenTools, install, ownKeys, type FeatureContext, type FeatureModules } from '../hooks/core/install'
import { EnvKeys } from '../hooks/core/key-variable'
import { Outbound } from '../hooks/core/outbound'
import { Receipts } from '../hooks/core/receipts'
import { startOne } from '../hooks/core/start'
import { modulesOf } from './fixtures/modules'

const MARKER = 'sk-modpack-marker-41c9'

// The kit's $ takes each event's whole input; these are the parts a person at the terminal would stamp.
const run = ($: Engine, command: string) =>
  $.command.run({ command, args: '', origin: { kind: 'composer' }, presentation: { isFullscreen: false, columns: 100 } })
const set = ($: Engine, key: string, value: string | number | boolean) =>
  $.config.set({ key, value, previous: value, provider: { plugin: 'engine', tier: 'core' }, origin: { kind: 'composer' } })

const context = (): FeatureContext => ({ outbound: new Outbound({}), ownKeys: [], env: new EnvKeys([], null) })

test('install: an off feature registers nothing, an on one its hook and the load context, and a throw leaves a receipt while the rest install', async ($, on) => {
  const receipts = new Receipts()
  const ctx = context()
  const { config } = parse({ stop_gate: true, secret_masking: true, loop_guard: true })
  const modules: FeatureModules = {
    ...modulesOf(),
    secret_masking: {
      tools: ['fake_mask'],
      install: () => {
        throw new Error('fake failure\n  on two lines')
      },
    },
    loop_guard: {
      tools: ['fake_loop'],
      install: (settings, fellBack, given) => {
        if (given !== ctx) throw new Error('not the load context')
        on('command.run', { command: 'fake-loop-guard' }, () => ({ text: 'loop guard fake, limit ' + settings.limit }))
        fellBack('fake fallback')
      },
    },
    diagrams: {
      tools: ['fake_draw'],
      install: () => {
        on('command.run', { command: 'fake-diagrams' }, () => ({ text: 'diagrams fake' }))
      },
    },
  }
  install(config, modules, receipts, ctx)
  on('command.run', ($$, e) => ({ text: 'unhooked ' + e.command }))

  expect((await run($, 'fake-loop-guard')).text).toBe('loop guard fake, limit 4')
  expect((await run($, 'fake-diagrams')).text).toBe('unhooked fake-diagrams')
  expect(receipts.standing('secret_masking')).toEqual({ kind: 'failed', reason: 'fake failure on two lines' })
  expect(receipts.standing('loop_guard')).toEqual({ kind: 'running', note: null, fallbacks: ['fake fallback'], dropped: 0 })
  expect([...hiddenTools(config, modules, receipts)].sort()).toEqual(['fake_draw', 'fake_mask'])
})

test("ownKeys reads each key field that holds a value, trimmed and longest first, a refused one included, as the outbound gate reads them", () => {
  const options = {
    typesafe_key: '  short-key-1234\n',
    openrouter_key: MARKER + ' has spaces',
    minimax_key: '',
    moonshot_key: '   ',
    zai_key: 42,
    stop_gate: true,
  }
  const keys = ownKeys(options)
  expect(keys).toEqual([
    { label: 'OPENROUTER_KEY', value: MARKER + ' has spaces' },
    { label: 'TYPESAFE_KEY', value: 'short-key-1234' },
  ])
  const gate = new Outbound(options)
  expect(gate.redact(keys.map(({ value }) => value).join(' | '))).toBe('⟦SECRET:OPENROUTER_KEY:REDACTED⟧ | ⟦SECRET:TYPESAFE_KEY:REDACTED⟧')
})

test('features install in table order, so Secret masking installs last and its unmask runs innermost', () => {
  const order: string[] = []
  const modules = modulesOf((id) => order.push(id))
  const { config, issues } = parse(Object.fromEntries(FEATURES.map(({ id }) => [id, true])))
  expect(issues).toEqual([])
  install(config, modules, new Receipts(), context())
  expect(order).toEqual(FEATURES.map(({ id }) => id))
  expect(order[order.length - 1]).toBe('secret_masking')
})

test('startOne starts only a running feature, and a throw, a fallback or a note leaves a receipt', async () => {
  const receipts = new Receipts()
  const { config } = parse({ loop_guard: true, diagrams: true, privacy: true })
  receipts.failed('privacy', 'install broke')
  const started: string[] = []
  await startOne(config, receipts, 'stop_gate', async () => {
    started.push('stop_gate')
  })
  await startOne(config, receipts, 'privacy', async () => {
    started.push('privacy')
  })
  await startOne(config, receipts, 'loop_guard', async (settings, fellBack, note) => {
    started.push('loop_guard ' + settings.limit)
    note('first note')
    fellBack('fake fallback')
    note('fake\nnote')
  })
  await startOne(config, receipts, 'diagrams', () => {
    throw new Error('register\nrefused')
  })
  expect(started).toEqual(['loop_guard 4'])
  expect(receipts.standing('loop_guard')).toEqual({ kind: 'running', note: 'fake note', fallbacks: ['fake fallback'], dropped: 0 })
  expect(receipts.standing('diagrams')).toEqual({ kind: 'failed', reason: 'at session start: register refused' })
  expect(receipts.standing('privacy')).toEqual({ kind: 'failed', reason: 'install broke' })
})

test('receipts keep eight distinct one-line notes and count the rest', () => {
  const receipts = new Receipts()
  for (let n = 0; n < 10; n += 1) receipts.fellBack('loop_guard', 'note ' + n)
  receipts.fellBack('loop_guard', 'note 0')
  const standing = receipts.standing('loop_guard')
  expect(standing.kind === 'running' && [standing.fallbacks.length, standing.fallbacks[7], standing.dropped]).toEqual([8, 'note 7', 2])
})

// What a session start reaches beneath the pack, with each toast and invalidation it raises recorded.
// The environment is empty, so Secret masking, off, finds no value of its own to unset.
function sessionFloor(on: On): { readonly toasts: string[]; readonly invalidated: string[] } {
  const raised = { toasts: [] as string[], invalidated: [] as string[] }
  mock.env(on, {})
  on('session.start', ($$, e) => ({ cwd: e.cwd }))
  on('command.register', ($$, e) => ({ value: { command: e.name } }))
  on('ui.toast', ($$, e) => {
    raised.toasts.push(e.text)
    return { value: undefined }
  })
  on('ui.invalidate', ($$, e) => {
    raised.invalidated.push(e.event)
    return { value: undefined }
  })
  return raised
}
const startSession = ($: Engine) => $.session.start({ cwd: '/tmp/modpack-test', surface: null, isInteractive: false })
// The test's $ has no tool.list, and a test's own hooks may make no call, so a plugin beside the pack asks for the list.
const LISTER: Plugin = {
  name: 'lister',
  register(on) {
    on('command.run', { command: 'list-tools' }, async ($) => ({ text: (await $.tool.list()).map((tool) => tool.name).join(',') }))
  },
}

test('the tool list hides the tools of a feature that is off or failed, read each time, so a start failure hides them too', { plugins: [LISTER] }, async ($, on) => {
  const parsed = parse({ loop_guard: true, diagrams: true })
  const receipts = new Receipts()
  const modules: FeatureModules = {
    ...modulesOf(),
    loop_guard: { tools: ['fake_loop'], install: () => {} },
    diagrams: { tools: ['fake_draw'], install: () => {} },
    ask_model: { tools: ['fake_ask'], install: () => {} },
  }
  install(parsed.config, modules, receipts, context())
  gui(on, {}, parsed, modules, receipts, context())
  const names = ['mcp__cc-modpack__fake_loop', 'mcp__cc-modpack__fake_draw', 'mcp__cc-modpack__fake_ask', 'Bash']
  on('tool.list', {}, () => ({ value: names.map((name) => ({ name, description: name, mcp: name !== 'Bash' })) }))
  const listed = async (): Promise<readonly string[]> => ((await run($, 'list-tools')).text ?? '').split(',')

  expect(await listed()).toEqual(['mcp__cc-modpack__fake_loop', 'mcp__cc-modpack__fake_draw', 'Bash'])
  await startOne(parsed.config, receipts, 'diagrams', () => {
    throw new Error('register refused')
  })
  expect(await listed()).toEqual(['mcp__cc-modpack__fake_loop', 'Bash'])
})

// A start that fails hides its feature's tools, so session start asks for the tool list again once the starts are done.
test('session start refreshes the /config rows, then the tool list', async ($, on) => {
  const raised = sessionFloor(on)
  await startSession($)
  expect(raised.invalidated).toEqual(['config.describe', 'tool.list'])
})

test('session start toasts the count of option problems, at each load', { options: { judge_base_url: 'http://bad.example', loop_guard_limit: 0 } }, async ($, on) => {
  const raised = sessionFloor(on)
  await startSession($)
  expect(raised.toasts).toEqual(['cc-modpack: 2 option problems. Each uses its default. Run /modpack.'])
})

test('one option problem gets its own wording', { options: { typesafe_key: MARKER + ' has spaces' } }, async ($, on) => {
  const raised = sessionFloor(on)
  await startSession($)
  expect(raised.toasts).toEqual(['cc-modpack: 1 option problem. It uses its default. Run /modpack.'])
})

test('with no option problems, session start shows no toast', { options: { loop_guard: true } }, async ($, on) => {
  const raised = sessionFloor(on)
  await startSession($)
  expect(raised.toasts).toEqual([])
})


// Keys from the environment, and /modpack keys

const KEY_FROM_ENV = 'ts-env-key-' + Math.random().toString(36).slice(2, 14)
/** printenv answers from `values`; a name not in it is unset. */
function printenvFloor(on: On, values: Readonly<Record<string, string>>): void {
  on('process.run', ($$, e) => {
    const value = e.argv[0] === 'printenv' ? values[e.argv[1] ?? ''] : undefined
    return { value: { exitCode: value === undefined ? 1 : 0, stdout: value === undefined ? '' : value + '\n', stderr: '', isStdoutTruncated: false, isStderrTruncated: false } }
  })
}

test('session start toasts a judge with no usable key, and how to set one', { options: { stop_gate: true } }, async ($, on) => {
  const raised = sessionFloor(on)
  printenvFloor(on, {})
  await startSession($)
  expect(raised.toasts).toEqual(['cc-modpack: no usable key for Judge (TypeSafe). Run /modpack keys.'])
})

test("an approved key field's own variable stands in for it: no toast, and /modpack says the variable's key is used", { options: { stop_gate: true, key_variables: 'TYPESAFE_API_KEY' } }, async ($, on) => {
  const raised = sessionFloor(on)
  printenvFloor(on, { TYPESAFE_API_KEY: KEY_FROM_ENV })
  on('settings.read', () => ({ value: {} }))
  await startSession($)
  expect(raised.toasts).toEqual([])
  const text = (await run($, 'modpack')).text ?? ''
  expect(text).toMatch(/\n {2}typesafe_key +\$TYPESAFE_API_KEY is set; its key is used\n/)
  expect(text).toMatch(/\n {2}minimax_key +not set\n/)
  expect(text.includes(KEY_FROM_ENV)).toBe(false)
})

test('a variable not approved is never read, so its key is never used', { options: { stop_gate: true, typesafe_key: MARKER } }, async ($, on) => {
  const raised = sessionFloor(on)
  const read: string[] = []
  on('process.run', ($$, e) => {
    read.push(e.argv.join(' '))
    return { value: { exitCode: 0, stdout: KEY_FROM_ENV + '\n', stderr: '', isStdoutTruncated: false, isStderrTruncated: false } }
  })
  on('settings.read', () => ({ value: {} }))
  await startSession($)
  await run($, 'modpack')
  expect(read).toEqual([])
  expect(raised.toasts).toEqual([])
  expect((await run($, 'modpack')).text ?? '').toMatch(/\n {2}typesafe_key +set\n/)
})

test('a key in use with neither its field nor its approved variable says how to set it in /modpack', { options: { stop_gate: true, key_variables: 'TYPESAFE_API_KEY' } }, async ($, on) => {
  sessionFloor(on)
  printenvFloor(on, {})
  on('settings.read', () => ({ value: {} }))
  await startSession($)
  expect((await run($, 'modpack')).text ?? '').toMatch(/\n {2}typesafe_key +not set: run \/modpack keys, or set TYPESAFE_API_KEY\n/)
})

// The engine runs the /plugin configure that /modpack keys asks for once the session is idle, which a test never reaches.
test('/modpack keys says what to do on the key screen it opens', { options: { loop_guard: true } }, async ($, on) => {
  sessionFloor(on)
  on('command.run', { command: 'plugin' }, () => ({ text: '' }))
  await startSession($)
  const result = await $.command.run({ command: 'modpack', args: ' keys ', origin: { kind: 'composer' }, presentation: { isFullscreen: false, columns: 100 } })
  expect(result.isTextDisplayOnly).toBe(true)
  expect(result.text ?? '').toMatch(/^Opening \/plugin configure cc-modpack@cc-modpack\. The key fields come first/)
  expect(result.text ?? '').toContain('TYPESAFE_API_KEY, OPENROUTER_API_KEY, MINIMAX_API_KEY, MOONSHOT_API_KEY, ZAI_API_KEY, DEEPSEEK_API_KEY')
})

const describeRow = ($: Engine, key: string) =>
  $.config.describe({ key, label: key, description: 'help', isHidden: false, provider: { plugin: 'engine', tier: 'core' } })

test(
  'a row whose saved value was refused shows, even while its feature is off, marked in its label, with the reason and the default in use',
  { options: { judge_base_url: 'http://bad.example', loop_guard_limit: 0, judge_model: 'jev 1' } },
  async ($, on) => {
    on('config.describe', ($$, e) => ({ label: e.label, description: e.description ?? '', isHidden: e.isHidden }))
    // The kit's floor echoes the label it is handed, so the label is the row key with the mark the pack adds.
    const refused = (key: string, mark: string, description: string) => ({ label: key + mark, description, isHidden: false })
    expect(await describeRow($, 'cc-modpack.judge_base_url')).toEqual(
      refused('cc-modpack.judge_base_url', ' (refused, using the default)', 'Saved value refused: must start with https://. Using the default.'),
    )
    expect(await describeRow($, 'cc-modpack.loop_guard_limit')).toEqual(
      refused('cc-modpack.loop_guard_limit', ' (refused, using 4)', 'Saved value refused: must be a whole number from 1 to 100. Using the default, 4.'),
    )
    expect(await describeRow($, 'cc-modpack.judge_model')).toEqual(
      refused(
        'cc-modpack.judge_model',
        ' (refused, using "jev-1.14.0")',
        'Saved value refused: must be a model id: up to 128 letters, digits and . _ : / @ + -. Using the default, "jev-1.14.0".',
      ),
    )
    // A sibling with no refused value stays hidden, and a shown row keeps its help.
    expect(await describeRow($, 'cc-modpack.judge_backend')).toEqual({ label: 'cc-modpack.judge_backend', description: 'help', isHidden: true })
    expect(await describeRow($, 'cc-modpack.loop_guard')).toEqual({ label: 'cc-modpack.loop_guard', description: 'help', isHidden: false })
  },
)

test('config.set refuses a bad value on a pack row and lets every other row through', async ($, on) => {
  on('config.set', ($$, e) => ({ value: e.value }))
  expect(await set($, 'theme', 'nonsense')).toEqual({ value: 'nonsense' })
  expect(await set($, 'other-pack.loop_guard_limit', 0)).toEqual({ value: 0 })
  expect(await set($, 'cc-modpack.loop_guard_limit', 0)).toEqual({ deny: 'must be a whole number from 1 to 100' })
  expect(await set($, 'cc-modpack.loop_guard_limit', 5)).toEqual({ value: 5 })
  expect(await set($, 'cc-modpack.diagram_check', true)).toEqual({ deny: 'needs Diagrams on' })
  expect(await set($, 'cc-modpack.judge_base_url', 'https://judge.example')).toEqual({
    value: 'https://judge.example',
  })
})

const hiddenRows = async ($: Engine, keys: readonly string[]): Promise<readonly string[]> => {
  const hidden: string[] = []
  for (const key of keys) {
    const row = await $.config.describe({ key, label: key, isHidden: false, provider: { plugin: 'engine', tier: 'core' } })
    if (row.isHidden) hidden.push(key)
  }
  return hidden
}

const ROWS = [
  'theme',
  'other-pack.loop_guard_limit',
  'cc-modpack.loop_guard',
  'cc-modpack.loop_guard_limit',
  'cc-modpack.judge_model',
  'cc-modpack.judged_rules_threshold',
  'cc-modpack.rules_dirs',
  'cc-modpack.stream_rules_repeat_gap',
  'cc-modpack.routes_zai_model',
  'cc-modpack.diagram_check',
  'cc-modpack.diagram_check_written_files',
] as const

test('config.describe hides the settings of off features and of groups no on feature uses', async ($, on) => {
  on('config.describe', ($$, e) => ({ label: e.label, isHidden: e.isHidden }))
  expect(await hiddenRows($, ROWS)).toEqual(ROWS.filter((key) => key.startsWith('cc-modpack.') && key !== 'cc-modpack.loop_guard'))
})

test('config.describe shows the settings of on features and their groups', { options: { loop_guard: true, judged_rules: true } }, async ($, on) => {
  on('config.describe', ($$, e) => ({ label: e.label, isHidden: e.isHidden }))
  expect(await hiddenRows($, ROWS)).toEqual([
    'cc-modpack.stream_rules_repeat_gap',
    'cc-modpack.routes_zai_model',
    'cc-modpack.diagram_check',
    'cc-modpack.diagram_check_written_files',
  ])
})

test('config.describe shows the Diagram check switch only while Diagrams is on', { options: { diagrams: true } }, async ($, on) => {
  on('config.describe', ($$, e) => ({ label: e.label, isHidden: e.isHidden }))
  expect(await hiddenRows($, ['cc-modpack.diagrams_d2_layout', 'cc-modpack.diagram_check', 'cc-modpack.diagram_check_written_files'])).toEqual([
    'cc-modpack.diagram_check_written_files',
  ])
})

test(
  '/modpack shows each feature, key status, environment and option problem, and never a key',
  {
    options: {
      stop_gate: true,
      priority_review: true,
      loop_guard: true,
      loop_guard_limit: 0,
      judge_base_url: 'https://judge.example.com',
      typesafe_key: MARKER,
      minimax_key: MARKER + ' has spaces',
    },
  },
  async ($, on) => {
    mock.env(on, { DISABLE_TELEMETRY: '1', DISABLE_NON_ESSENTIAL_MODEL_CALLS: '1' })
    on('settings.read', () => ({ value: {} }))
    const result = await run($, 'modpack')
    const text = result.text ?? ''
    expect(result.isTextDisplayOnly).toBe(true)
    for (const line of [
      /Stop gate +on\n/,
      /Priority review +on\n/,
      /Loop guard +on\n/,
      /Edit scorecard +off\n/,
      /typesafe_key +set\n/,
      /openrouter_key +not set\n/,
      /minimax_key +set, not usable\n/,
      /Judge origin +https:\/\/judge\.example\.com\n/,
      /DISABLE_TELEMETRY +1\n/,
      /DISABLE_ERROR_REPORTING +unset\n/,
      /DISABLE_NON_ESSENTIAL_MODEL_CALLS +1\n/,
      /loop_guard_limit: must be a whole number from 1 to 100/,
      /minimax_key: is not a usable key/,
    ]) {
      expect(text).toMatch(line)
    }
    expect(text.includes(MARKER)).toBe(false)
    expect(text).not.toContain('Warnings')
  },
)

test(
  '/modpack shows the Code Mode variable and warns of pack options in project or local settings',
  { options: { loop_guard: true } },
  async ($, on) => {
    mock.env(on, { CLAUDE_CODE_EXPERIMENTAL_CODE_MODE: '1' })
    type Layer = Readonly<Record<string, unknown>> | 'refused'
    let layers: { readonly project: Layer; readonly local: Layer } = {
      project: { pluginConfigs: { 'cc-modpack@inline': { options: { typesafe_key: MARKER } } } },
      local: { pluginConfigs: { 'cc-modpack-fork': {}, 'other-pack': {} } },
    }
    on('settings.read', ($$, e) => {
      const layer = e.source === 'project' ? layers.project : e.source === 'local' ? layers.local : {}
      return layer === 'refused' ? { deny: 'unreadable' } : { value: layer }
    })
    const text = (await run($, 'modpack')).text ?? ''
    expect(text).toMatch(/CLAUDE_CODE_EXPERIMENTAL_CODE_MODE +1\n/)
    expect(text).toMatch(/\nWarnings\n {2}project settings \(\.claude\/settings\.json\) hold cc-modpack options, which the engine ignores there; set them in \/config\n\n/)
    expect(text.includes(MARKER)).toBe(false)

    layers = { project: { pluginConfigs: 'not a record' }, local: { pluginConfigs: { 'cc-modpack': {} } } }
    const again = (await run($, 'modpack')).text ?? ''
    expect(again).toMatch(/\nWarnings\n {2}local settings \(\.claude\/settings\.local\.json\) hold cc-modpack options/)
    expect(again.includes('project settings')).toBe(false)

    layers = { project: 'refused', local: {} }
    expect((await run($, 'modpack')).text ?? '').toMatch(
      /\nWarnings\n {2}project settings \(\.claude\/settings\.json\) could not be read, so options there were not checked\n\n/,
    )

    layers = { project: {}, local: {} }
    expect((await run($, 'modpack')).text ?? '').not.toContain('Warnings')
  },
)

const ATTRIBUTION_CASES = [
  { header: '0', options: { decision_memory: true, omfg: true }, note: '/omfg and Decision memory run their' },
  { header: 'off', options: { omfg: true }, note: '/omfg runs its' },
  { header: '0', options: { loop_guard: true }, note: null },
  { header: '1', options: { decision_memory: true }, note: null },
  { header: undefined, options: { decision_memory: true }, note: null },
] as const

for (const { header, options, note } of ATTRIBUTION_CASES) {
  test('/modpack with CLAUDE_CODE_ATTRIBUTION_HEADER ' + (header ?? 'unset') + ' and ' + Object.keys(options).join(', ') + ' on ' + (note === null ? 'shows the variable alone' : 'says the model calls run as agents'), { options }, async ($, on) => {
    mock.env(on, header === undefined ? {} : { CLAUDE_CODE_ATTRIBUTION_HEADER: header })
    on('settings.read', () => ({ value: {} }))
    const text = (await run($, 'modpack')).text ?? ''
    expect(text).toMatch(new RegExp('\\n {2}CLAUDE_CODE_ATTRIBUTION_HEADER +' + (header ?? 'unset') + '\\n'))
    expect(text).not.toContain('Warnings')
    if (note === null) expect(text).not.toContain('background agents')
    else expect(text).toContain('\n  With the billing line off, ' + note + ' model calls as background agents, cc-modpack:model-call-<n> for each model.\n')
  })
}

// /modpack probe

const PROBE_KEYS = { typesafe_key: 'ts-probe-key-7c1e93d0a4', minimax_key: 'mm-probe-key-52b8f0c6e1', deepseek_key: 'ds-probe-key-0a6d4e9b37' } as const
// Stop gate uses the judge. Subagent routing sends Explore to MiniMax and Plan to Z.ai, which has no key; DeepSeek has a key and no route.
const PROBED = { stop_gate: true, subagent_routing: true, subagent_routing_explore_route: 'minimax', subagent_routing_plan_route: 'zai', ...PROBE_KEYS } as const
const JUDGE = 'https://api.typesafe.ai/v1/systemone'
const MINIMAX = 'https://api.minimax.io/anthropic/v1/messages'
const DEEPSEEK = 'https://api.deepseek.com/anthropic/v1/messages'
const CONFIRM_LABEL = 'Make the calls'
const NOT_CONFIRMED = 'Not confirmed. Nothing was called.'

type Fetched = { readonly url: string; readonly init: HttpInit }
type Backend = { readonly delayMs: number; readonly response: HttpResponse }
const reply = (status: number, body: unknown): HttpResponse => ({ status, ok: status >= 200 && status < 300, headers: { 'content-type': 'application/json' }, text: JSON.stringify(body) })
const JUDGED = reply(200, { answers: { probe: { type: 'noul', noul: 0.97 } }, model: 'jev-1.14.0', usage: { input_tokens: 9 } })
const completed = (model: string): HttpResponse =>
  reply(200, { id: 'msg_probe', type: 'message', role: 'assistant', model, content: [{ type: 'text', text: 'ok' }], stop_reason: 'end_turn', usage: { input_tokens: 7, output_tokens: 1 } })

/**
 * What sits beneath the pack for a probe: backends that answer by URL after
 * their delay on the mocked clock, a person who answers the question with
 * `answer` (null dismisses it, as a -p run refuses it), and the surfaces the
 * session draws on.
 */
function probeFloor(
  on: On,
  answer: string | null,
  surfaces: readonly ('terminal' | 'desktop')[],
  backends: Readonly<Record<string, Backend>> = {},
): { readonly clock: MockClock; readonly fetched: Fetched[]; readonly questions: string[] } {
  const seen = { clock: mock.clock(on, { now: 5_000 }), fetched: [] as Fetched[], questions: [] as string[] }
  mock.env(on, {})
  on('settings.read', () => ({ value: {} }))
  on('session.surfaces', () => ({ value: [...surfaces] }))
  on('tool.call', { tool: 'AskUserQuestion' }, ($$, e) => {
    const question = e.questions[0]?.question ?? ''
    seen.questions.push(question)
    return answer === null ? { deny: 'no one can answer' } : { result: { questions: [], answers: { [question]: answer } } }
  })
  on('http.fetch', async ($$, e) => {
    seen.fetched.push({ url: e.url, init: e.init ?? {} })
    const backend = backends[e.url]
    if (backend === undefined) return { deny: 'no backend at ' + e.url }
    await seen.clock.sleep(backend.delayMs)
    return { value: backend.response }
  })
  return seen
}

/** /modpack probe, with the mocked clock moved far enough for every backend to answer. */
async function runProbe($: Engine, clock: MockClock): Promise<string> {
  const pending = $.command.run({ command: 'modpack', args: ' probe ', origin: { kind: 'composer' }, presentation: { isFullscreen: false, columns: 100 } })
  await clock.settle()
  await clock.advance(1_000)
  return (await pending).text ?? ''
}

const sentBody = (call: Fetched | undefined): unknown => JSON.parse(typeof call?.init.body === 'string' ? call.init.body : 'null')

test('plain /modpack asks nothing and calls nothing, with judge and route features on and their keys set', { options: { ...PROBED, ask_model: true } }, async ($, on) => {
  const { fetched, questions } = probeFloor(on, CONFIRM_LABEL, ['terminal'], { [JUDGE]: { delayMs: 0, response: JUDGED } })
  expect((await run($, 'modpack')).text ?? '').toMatch(/Stop gate +on\n/)
  expect([fetched, questions]).toEqual([[], []])
})

test('/modpack probe asks first, names each call, and a no calls nothing', { options: PROBED }, async ($, on) => {
  const { clock, fetched, questions } = probeFloor(on, 'Cancel', ['terminal'])
  expect(await runProbe($, clock)).toBe(NOT_CONFIRMED)
  expect(questions).toEqual(['Make 2 calls, one each to Judge (TypeSafe), MiniMax? Each may cost money.'])
  expect(fetched).toEqual([])
})

test('/modpack probe takes only the confirm label: text typed under Other calls nothing', { options: PROBED }, async ($, on) => {
  const { clock, fetched } = probeFloor(on, CONFIRM_LABEL + ', but only the judge', ['terminal'])
  expect(await runProbe($, clock)).toBe(NOT_CONFIRMED)
  expect(fetched).toEqual([])
})

test('/modpack probe, confirmed, makes one call to each backend in use and shows its time and the model that answered', { options: PROBED }, async ($, on) => {
  const { clock, fetched } = probeFloor(on, CONFIRM_LABEL, ['terminal'], {
    [JUDGE]: { delayMs: 120, response: JUDGED },
    [MINIMAX]: { delayMs: 340, response: completed('MiniMax-M4') },
  })
  const text = await runProbe($, clock)
  expect(text.split('\n')[0]).toBe('Probe: one call to each judge and provider in use')
  expect(text).toMatch(/\n {2}Judge \(TypeSafe\) +ok in 120 ms, answered by jev-1\.14\.0\n/)
  expect(text).toMatch(/\n {2}MiniMax +ok in 340 ms, answered by MiniMax-M4\n/)
  expect(text).toMatch(/\n {2}Z\.ai +not called: no usable key is set$/)
  expect(text).not.toContain('DeepSeek')
  // One call each, with its own key, no redirect followed, and only the probe's own words.
  expect(fetched.map((call) => call.url).sort()).toEqual([JUDGE, MINIMAX].sort())
  const judged = fetched.find((call) => call.url === JUDGE)
  const routed = fetched.find((call) => call.url === MINIMAX)
  expect([judged?.init.headers?.['Authorization'], judged?.init.redirect]).toEqual(['Bearer ' + PROBE_KEYS.typesafe_key, 'manual'])
  expect([routed?.init.headers?.['authorization'], routed?.init.redirect]).toEqual(['Bearer ' + PROBE_KEYS.minimax_key, 'manual'])
  expect(sentBody(judged)).toEqual({
    model: 'jev-1.14.0',
    state: { probe: 'This is a connection check from the cc-modpack plugin.' },
    questions: { probe: { type: 'noul', instructions: 'Is the text in `probe` a connection check?' } },
  })
  expect(sentBody(routed)).toEqual({ model: 'MiniMax-M4', max_tokens: 256, messages: [{ role: 'user', content: 'Reply with the word ok.' }] })
  expect(text.includes(PROBE_KEYS.typesafe_key) || text.includes(PROBE_KEYS.minimax_key)).toBe(false)
})

test('/modpack probe shows the cause of each backend that fails, checked by the core parsers, beside one that answers', { options: { ...PROBED, subagent_routing_plan_route: 'deepseek' } }, async ($, on) => {
  const { clock } = probeFloor(on, CONFIRM_LABEL, ['terminal'], {
    // A number outside [0, 1] is no answer.
    [JUDGE]: { delayMs: 50, response: reply(200, { answers: { probe: { type: 'noul', noul: 1.5 } }, model: 'jev-1.14.0' }) },
    [MINIMAX]: { delayMs: 80, response: reply(401, { error: { message: 'invalid api key' } }) },
    [DEEPSEEK]: { delayMs: 200, response: completed('deepseek-v4-pro') },
  })
  const text = await runProbe($, clock)
  expect(text).toMatch(/\n {2}Judge \(TypeSafe\) +failed: judge answer was malformed\n/)
  expect(text).toMatch(/\n {2}MiniMax +failed: MiniMax answered 401: invalid api key\n/)
  expect(text).toMatch(/\n {2}DeepSeek +ok in 200 ms, answered by deepseek-v4-pro$/)
})

test('/modpack probe with Ask model on calls every provider whose key is set, since a call may name any', { options: { ask_model: true, ...PROBE_KEYS } }, async ($, on) => {
  const { clock, fetched, questions } = probeFloor(on, CONFIRM_LABEL, ['terminal'], {
    [MINIMAX]: { delayMs: 10, response: completed('MiniMax-M4') },
    [DEEPSEEK]: { delayMs: 10, response: completed('deepseek-v4-pro') },
  })
  const text = await runProbe($, clock)
  expect(questions).toEqual(['Make 2 calls, one each to MiniMax, DeepSeek? Each may cost money.'])
  expect(fetched.map((call) => call.url)).toEqual([MINIMAX, DEEPSEEK])
  for (const name of ['Moonshot', 'Z\\.ai', 'OpenRouter']) expect(text).toMatch(new RegExp('\\n {2}' + name + ' +not called: no usable key is set(\\n|$)'))
})

for (const [why, options, expected] of [
  ['no key is set', { stop_gate: true, subagent_routing: true, subagent_routing_explore_route: 'minimax' }, 'Nothing to probe: no usable key is set for Judge (TypeSafe), MiniMax. Nothing was called.'],
  ['no feature uses a backend', { loop_guard: true, ...PROBE_KEYS }, 'Nothing to probe: no switched-on feature calls a judge or a provider. Nothing was called.'],
] as const) {
  test('/modpack probe when ' + why + ' asks nothing and calls nothing', { options }, async ($, on) => {
    const { clock, fetched, questions } = probeFloor(on, CONFIRM_LABEL, ['terminal'], { [JUDGE]: { delayMs: 0, response: JUDGED } })
    expect(await runProbe($, clock)).toBe(expected)
    expect([fetched, questions]).toEqual([[], []])
  })
}

for (const [why, surfaces, expected] of [
  ['in claude -p, where no one can confirm, refuses with that reason', [], 'The probe needs your go-ahead, and this run cannot ask for it (claude -p). Nothing was called.'],
  ['dismissed at the terminal is not confirmed', ['terminal'], NOT_CONFIRMED],
] as const) {
  test('/modpack probe ' + why + ', and calls nothing', { options: PROBED }, async ($, on) => {
    const { clock, fetched, questions } = probeFloor(on, null, surfaces, { [JUDGE]: { delayMs: 0, response: JUDGED } })
    expect(await runProbe($, clock)).toBe(expected)
    expect(questions.length).toBe(1)
    expect(fetched).toEqual([])
  })
}
