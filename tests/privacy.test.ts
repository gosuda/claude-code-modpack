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

// The rest of the row note, after what applies now. A test that pins the whole row fails if the note is cut.
const LATER = "; switching off applies at the next start; not touched: server-side usage accounting, other tools' telemetry, OpenTelemetry export"
const row = (text: string): RegExp => new RegExp('\\n {2}Privacy +' + text.replace(/[.*+?^${}()|[\]\\]/g, '\\$&') + '\\n')

test('on: the core session start sets both variables, and the row says what applies now, at the next start and not at all', { options: { privacy: true } }, async ($, on) => {
  const vars = engine(on)
  await start($)
  expect(Object.fromEntries(vars)).toEqual({ DISABLE_TELEMETRY: '1', DISABLE_ERROR_REPORTING: '1' })
  const text = await modpack($)
  expect(text).toMatch(row('on: DISABLE_TELEMETRY=1 and DISABLE_ERROR_REPORTING=1 now' + LATER))
  expect(text).toMatch(/\n {2}DISABLE_TELEMETRY +1\n/)
})

test('with analytics left on, only error reporting is switched off', { options: { privacy: true, privacy_analytics_off: false } }, async ($, on) => {
  const vars = engine(on)
  await start($)
  expect(Object.fromEntries(vars)).toEqual({ DISABLE_ERROR_REPORTING: '1' })
  expect(await modpack($)).toMatch(row('on: DISABLE_ERROR_REPORTING=1 now' + LATER))
})

test('with both settings off, Privacy sets nothing and says so', { options: { privacy: true, privacy_analytics_off: false, privacy_error_reporting_off: false } }, async ($, on) => {
  const vars = engine(on)
  await start($)
  expect(vars.size).toBe(0)
  expect(await modpack($)).toMatch(row('on: both settings are off, so it sets nothing' + LATER))
})

test('a held set and a refused set each leave a receipt beside the note, and Privacy keeps running', { options: { privacy: true } }, async ($, on) => {
  const vars = engine(on, { held: 'DISABLE_TELEMETRY', hookDeny: 'DISABLE_ERROR_REPORTING' })
  await start($)
  expect(vars.size).toBe(0)
  expect(await modpack($)).toMatch(
    new RegExp(
      '\\n {2}Privacy +on: DISABLE_TELEMETRY and DISABLE_ERROR_REPORTING not set; switching off .*OpenTelemetry export, ' +
        'fell back: DISABLE_TELEMETRY is not set: held by policy; DISABLE_ERROR_REPORTING is not set: .*refused by a hook.*\\n',
    ),
  )
})

test('one set and one held: the longest note is shown whole', { options: { privacy: true } }, async ($, on) => {
  const vars = engine(on, { held: 'DISABLE_TELEMETRY' })
  await start($)
  expect(Object.fromEntries(vars)).toEqual({ DISABLE_ERROR_REPORTING: '1' })
  expect(await modpack($)).toMatch(
    row('on: DISABLE_ERROR_REPORTING=1 now; DISABLE_TELEMETRY not set' + LATER + ', fell back: DISABLE_TELEMETRY is not set: held by policy'),
  )
})

test('off: session start sets nothing and the row says off', async ($, on) => {
  const vars = engine(on)
  await start($)
  expect(vars.size).toBe(0)
  expect(await modpack($)).toMatch(/\n {2}Privacy +off\n/)
})
