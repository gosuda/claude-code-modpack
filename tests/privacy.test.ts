import type { On } from 'claude-code'
import { expect, test, type Engine } from 'claude-code/testing'

// The engine beneath the pack, as far as session start and /modpack reach it.
// env.get and env.set share one table, so /modpack reads what the start set.
function engine(on: On, refuse: { readonly held?: string; readonly hookDeny?: string } = {}): ReadonlyMap<string, string> {
  const vars = new Map<string, string>()
  on('session.start', ($$, e) => ({ cwd: e.cwd }))
  on('command.register', ($$, e) => ({ value: { command: e.name } }))
  on('settings.read', () => ({ value: {} }))
  on('env.get', ($$, e) => ({ value: vars.get(e.name) }))
  on('env.set', ($$, e) => {
    if (e.name === refuse.held) return { value: { deny: 'held by policy' } }
    if (e.name === refuse.hookDeny) return { deny: 'refused by a hook' }
    if (e.value === undefined) vars.delete(e.name)
    else vars.set(e.name, e.value)
    return { value: {} }
  })
  return vars
}

const start = ($: Engine) => $.session.start({ cwd: '/tmp/modpack-test', surface: null, isInteractive: false })
const modpack = async ($: Engine): Promise<string> =>
  (await $.command.run({ command: 'modpack', args: '', origin: { kind: 'composer' }, presentation: { isFullscreen: false, columns: 100 } })).text ?? ''

const NEXT_START =
  '  Next start: Privacy writes no settings file. It sets its variables again at each start while it is on, and switching it or a setting off takes effect at the next start.'
const NOT_TOUCHED =
  "  Not touched: server-side usage accounting, other tools' telemetry and usage polling, and OpenTelemetry export (CLAUDE_CODE_ENABLE_TELEMETRY)."

test('on: the core session start sets both variables, and /modpack says what applies now, at the next start and not at all', { options: { privacy: true } }, async ($, on) => {
  const vars = engine(on)
  await start($)
  expect(Object.fromEntries(vars)).toEqual({ DISABLE_TELEMETRY: '1', DISABLE_ERROR_REPORTING: '1' })
  const text = await modpack($)
  expect(text).toMatch(/\n {2}Privacy +on\n/)
  expect(text).toMatch(/\n {2}DISABLE_TELEMETRY +1\n/)
  expect(text.endsWith(
    [
      '\n\nPrivacy',
      '  Now: DISABLE_TELEMETRY=1 (analytics events) and DISABLE_ERROR_REPORTING=1 (error reports) are set for the rest of this session, and processes started since inherit them.',
      NEXT_START,
      NOT_TOUCHED,
    ].join('\n'),
  )).toBe(true)
})

test('with analytics left on, only error reporting is switched off', { options: { privacy: true, privacy_analytics_off: false } }, async ($, on) => {
  const vars = engine(on)
  await start($)
  expect(Object.fromEntries(vars)).toEqual({ DISABLE_ERROR_REPORTING: '1' })
  expect(await modpack($)).toContain(
    '\n  Now: DISABLE_ERROR_REPORTING=1 (error reports) is set for the rest of this session, and processes started since inherit it.\n',
  )
})

test('with both settings off, Privacy sets nothing and says so', { options: { privacy: true, privacy_analytics_off: false, privacy_error_reporting_off: false } }, async ($, on) => {
  const vars = engine(on)
  await start($)
  expect(vars.size).toBe(0)
  expect(await modpack($)).toContain('\n  Now: both Privacy settings are off, so it sets nothing.\n')
})

test('a held set and a refused set each leave a receipt, and Privacy keeps running', { options: { privacy: true } }, async ($, on) => {
  const vars = engine(on, { held: 'DISABLE_TELEMETRY', hookDeny: 'DISABLE_ERROR_REPORTING' })
  await start($)
  expect(vars.size).toBe(0)
  const text = await modpack($)
  expect(text).toMatch(/\n {2}Privacy +on, fell back: DISABLE_TELEMETRY is not set: held by policy; DISABLE_ERROR_REPORTING is not set: .*refused by a hook.*\n/)
  expect(text).toContain('\n  Now: DISABLE_TELEMETRY and DISABLE_ERROR_REPORTING are not set to 1; a refusal shows in the Privacy row above.\n')
})

test('off: session start sets nothing and /modpack has no Privacy section', async ($, on) => {
  const vars = engine(on)
  await start($)
  expect(vars.size).toBe(0)
  const text = await modpack($)
  expect(text).toMatch(/\n {2}Privacy +off\n/)
  expect(text).not.toContain('\n\nPrivacy')
})
