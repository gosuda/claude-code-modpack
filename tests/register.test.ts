import type { On } from 'claude-code'
import { expect, mock, test, type Engine, type Plugin } from 'claude-code/testing'
import { parse } from '../hooks/core/config'
import { FEATURES } from '../hooks/core/features'
import { gui } from '../hooks/core/gui'
import { hiddenTools, install, ownKeys, type FeatureContext, type FeatureModules } from '../hooks/core/install'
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

const context = (): FeatureContext => ({ outbound: new Outbound({}), ownKeys: [] })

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
  gui(on, {}, parsed, modules, receipts)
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
  { header: '0', options: { decision_memory: true, omfg: true }, warns: '/omfg and Decision memory' },
  { header: '0', options: { omfg: true }, warns: '/omfg' },
  { header: '0', options: { loop_guard: true }, warns: null },
  { header: '1', options: { decision_memory: true }, warns: null },
  { header: undefined, options: { decision_memory: true }, warns: null },
] as const

for (const { header, options, warns } of ATTRIBUTION_CASES) {
  test('/modpack with CLAUDE_CODE_ATTRIBUTION_HEADER ' + (header ?? 'unset') + ' and ' + Object.keys(options).join(', ') + ' on ' + (warns === null ? 'warns of nothing' : 'warns that ' + warns + ' cannot run'), { options }, async ($, on) => {
    mock.env(on, header === undefined ? {} : { CLAUDE_CODE_ATTRIBUTION_HEADER: header })
    on('settings.read', () => ({ value: {} }))
    const text = (await run($, 'modpack')).text ?? ''
    if (warns === null) expect(text).not.toContain('Warnings')
    else expect(text).toContain('\nWarnings\n  CLAUDE_CODE_ATTRIBUTION_HEADER is 0: in Claude Code 2.1.337 plugin model calls then fail with HTTP 429, so ' + warns + ' cannot run\n')
  })
}
