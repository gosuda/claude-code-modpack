import { expect, mock, test, type Engine } from 'claude-code/testing'
import { parse } from '../hooks/core/config'
import { install } from '../hooks/core/install'
import { Receipts } from '../hooks/core/receipts'

const MARKER = 'sk-modpack-marker-41c9'

// The kit's $ takes each event's whole input; these are the parts a person at the terminal would stamp.
const run = ($: Engine, command: string) =>
  $.command.run({ command, args: '', origin: { kind: 'composer' }, presentation: { isFullscreen: false, columns: 100 } })
const set = ($: Engine, key: string, value: string | number | boolean) =>
  $.config.set({ key, value, previous: value, provider: { plugin: 'engine', tier: 'core' }, origin: { kind: 'composer' } })

test('install: an off feature registers nothing, an on one its hook, and a throw leaves a receipt while the rest install', async ($, on) => {
  const receipts = new Receipts()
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
        install: (settings, fellBack) => {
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
  )
  on('command.run', ($$, e) => ({ text: 'unhooked ' + e.command }))

  expect((await run($, 'fake-loop-guard')).text).toBe('loop guard fake, limit 4')
  expect((await run($, 'fake-diagrams')).text).toBe('unhooked fake-diagrams')
  expect(receipts.standing('secret_masking')).toEqual({ kind: 'failed', reason: 'fake failure on two lines' })
  expect(receipts.standing('loop_guard')).toEqual({ kind: 'running', fallbacks: ['fake fallback'], dropped: 0 })
  expect(receipts.standing('stop_gate')).toEqual({ kind: 'not-built' })
  expect([...hiddenTools].sort()).toEqual(['fake_draw', 'fake_mask'])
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
  expect(await set($, 'cc-modpack.loop_guard_limit', 0)).toEqual({
    deny: 'loop_guard_limit: must be a whole number from 1 to 100',
  })
  expect(await set($, 'cc-modpack.loop_guard_limit', 5)).toEqual({ value: 5 })
  expect(await set($, 'cc-modpack.diagram_check', true)).toEqual({ deny: 'diagram_check: needs Diagrams on' })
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
] as const

test('config.describe hides the settings of off features and of groups no on feature uses', async ($, on) => {
  on('config.describe', ($$, e) => ({ label: e.label, isHidden: e.isHidden }))
  expect(await hiddenRows($, ROWS)).toEqual(ROWS.filter((key) => key.startsWith('cc-modpack.') && key !== 'cc-modpack.loop_guard'))
})

test('config.describe shows the settings of on features and their groups', { options: { loop_guard: true, judged_rules: true } }, async ($, on) => {
  on('config.describe', ($$, e) => ({ label: e.label, isHidden: e.isHidden }))
  expect(await hiddenRows($, ROWS)).toEqual(['cc-modpack.stream_rules_repeat_gap', 'cc-modpack.routes_zai_model'])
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
    const result = await run($, 'modpack')
    const text = result.text ?? ''
    expect(result.isTextDisplayOnly).toBe(true)
    for (const line of [
      /Stop gate +on, not built yet\n/,
      /Loop guard +on, not built yet\n/,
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
  },
)
