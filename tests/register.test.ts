import { expect, mock, test, type Engine } from 'claude-code/testing'
import { parse } from '../hooks/core/config'
import { FEATURES } from '../hooks/core/features'
import { install, type FeatureModules } from '../hooks/core/install'
import { Outbound } from '../hooks/core/outbound'
import { Receipts } from '../hooks/core/receipts'
import { startOne } from '../hooks/core/start'

const MARKER = 'sk-modpack-marker-41c9'

// The kit's $ takes each event's whole input; these are the parts a person at the terminal would stamp.
const run = ($: Engine, command: string) =>
  $.command.run({ command, args: '', origin: { kind: 'composer' }, presentation: { isFullscreen: false, columns: 100 } })
const set = ($: Engine, key: string, value: string | number | boolean) =>
  $.config.set({ key, value, previous: value, provider: { plugin: 'engine', tier: 'core' }, origin: { kind: 'composer' } })

test('install: an off feature registers nothing, an on one its hook and the load gate, and a throw leaves a receipt while the rest install', async ($, on) => {
  const receipts = new Receipts()
  const outbound = new Outbound({})
  const { config } = parse({ stop_gate: true, secret_masking: true, loop_guard: true })
  const hiddenTools = install(
    config,
    {
      secret_masking: {
        tools: ['fake_mask'],
        install: () => {
          throw new Error('fake failure\n  on two lines')
        },
      },
      loop_guard: {
        tools: ['fake_loop'],
        install: (settings, fellBack, gate) => {
          if (gate !== outbound) throw new Error('not the load gate')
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
    },
    receipts,
    outbound,
  )
  on('command.run', ($$, e) => ({ text: 'unhooked ' + e.command }))

  expect((await run($, 'fake-loop-guard')).text).toBe('loop guard fake, limit 4')
  expect((await run($, 'fake-diagrams')).text).toBe('unhooked fake-diagrams')
  expect(receipts.standing('secret_masking')).toEqual({ kind: 'failed', reason: 'fake failure on two lines' })
  expect(receipts.standing('loop_guard')).toEqual({ kind: 'running', fallbacks: ['fake fallback'], dropped: 0 })
  expect(receipts.standing('stop_gate')).toEqual({ kind: 'not-built' })
  expect([...hiddenTools].sort()).toEqual(['fake_draw', 'fake_mask'])
})

test('features install in table order, so Secret masking installs last and its unmask runs innermost', () => {
  const order: string[] = []
  const modules: FeatureModules = Object.fromEntries(FEATURES.map(({ id }) => [id, { tools: [], install: () => order.push(id) }]))
  const { config, issues } = parse(Object.fromEntries(FEATURES.map(({ id }) => [id, true])))
  expect(issues).toEqual([])
  install(config, modules, new Receipts(), new Outbound({}))
  expect(order).toEqual(FEATURES.map(({ id }) => id))
  expect(order[order.length - 1]).toBe('secret_masking')
})

test('startOne starts only a running feature, and a throw or a fallback leaves a receipt', async () => {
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
  await startOne(config, receipts, 'loop_guard', async (settings, fellBack) => {
    started.push('loop_guard ' + settings.limit)
    fellBack('fake fallback')
  })
  await startOne(config, receipts, 'diagrams', () => {
    throw new Error('register\nrefused')
  })
  expect(started).toEqual(['loop_guard 4'])
  expect(receipts.standing('loop_guard')).toEqual({ kind: 'running', fallbacks: ['fake fallback'], dropped: 0 })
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
      /Stop gate +on, not built yet\n/,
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
