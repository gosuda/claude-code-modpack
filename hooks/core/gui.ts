import type { EngineInterface, On, PluginOptions, PluginState } from 'claude-code'
import { JUDGE_ORIGINS, refusal, type ModpackConfig, type ParseResult } from './config'
import { FEATURES, GROUPS, type OptionKey, type SecretKey } from './features'
import type { Receipts, Standing } from './receipts'

// The manifest's name. Rows are keyed "<plugin>.<field>" and tools "mcp__<plugin>__<name>"; register runs before $ exists.
const PLUGIN = 'cc-modpack'
const ROW = PLUGIN + '.'
const SEC_DEFAULT = 'cc-plugin-sec-default'

const SECRETS: readonly SecretKey[] = [...new Set(Object.values(GROUPS).flatMap((group) => group.secrets))]
const OPTION_KEYS: readonly OptionKey[] = [
  ...FEATURES.flatMap((feature) => [feature.id, ...feature.settings]),
  ...Object.values(GROUPS).flatMap((group) => group.settings),
  ...SECRETS,
]
// The config hooks fire for every /config row, built-ins included; this matcher keeps them on the pack's own.
const ROW_KEYS: readonly string[] = OPTION_KEYS.map((key) => ROW + key)

/** Whether each setting row shows: a feature's own while it is on, a group's while any feature using it is on. */
function settingsShown(config: ModpackConfig): ReadonlyMap<string, boolean> {
  const shown = new Map<string, boolean>()
  for (const feature of FEATURES) {
    const isOn = config[feature.id].enabled
    for (const key of feature.settings) shown.set(key, isOn)
    for (const group of feature.groups) {
      for (const key of GROUPS[group].settings) shown.set(key, shown.get(key) === true || isOn)
    }
  }
  return shown
}

/** Registers the /config hooks, the hiding of tools whose feature is not running, and /modpack. */
export function gui(on: On, options: PluginOptions, parsed: ParseResult, hiddenTools: ReadonlySet<string>, receipts: Receipts): void {
  const shown = settingsShown(parsed.config)

  on('session.start', async ($, e, next) => {
    const started = await next(e)
    $.ui.invalidate('config.describe')
    await $.command.register({ name: 'modpack', description: 'Show which cc-modpack features run, and what each fell back on.' })
    return started
  })

  on('config.describe', { key: ROW_KEYS }, async ($, e, next) => {
    const row = await next(e)
    return shown.get(e.key.slice(ROW.length)) === false ? { ...row, isHidden: true } : row
  })

  on('config.set', { key: ROW_KEYS }, ($, e, next) => {
    const field = e.key.slice(ROW.length)
    const reason = refusal(options, field, e.value)
    return reason === undefined ? next(e) : { deny: field + ': ' + reason }
  }).catch(($, e, next) => (next.called ? next(e) : { deny: 'cc-modpack could not check this value, so it was not saved' }))

  // A switch-off reload keeps a registered tool listed (docs/spikes.md S4e); dropping it here removes it.
  const hidden = new Set([...hiddenTools].map((tool) => 'mcp__' + PLUGIN + '__' + tool))
  if (hidden.size > 0) {
    on('tool.list', async ($, e, next) => {
      const listed = await next(e)
      return listed.value === undefined ? listed : { value: listed.value.filter((tool) => !hidden.has(tool.name)) }
    }).catch(($, e, next) => next(e))
  }

  on('command.run', { command: 'modpack' }, async ($) => ({
    text: await status($, options, parsed, receipts),
    isTextDisplayOnly: true,
  })).catch(() => ({ text: 'cc-modpack could not build its status.', isTextDisplayOnly: true }))
}

function featureRow(isOn: boolean, standing: Standing): string {
  if (!isOn) return 'off'
  switch (standing.kind) {
    case 'running': {
      if (standing.fallbacks.length === 0) return 'on'
      const more = standing.dropped > 0 ? ' (and ' + standing.dropped + ' later notes)' : ''
      return 'on, fell back: ' + standing.fallbacks.join('; ') + more
    }
    case 'not-built':
      return 'on, not built yet'
    case 'failed':
      return 'failed to install: ' + standing.reason
    default: {
      const unknown: never = standing
      return unknown
    }
  }
}

function keyRow(options: PluginOptions, parsed: ParseResult, key: SecretKey): string {
  if (parsed.issues.some((issue) => issue.key === key)) return 'set, not usable'
  const raw = options[key]
  return typeof raw === 'string' && raw.trim() !== '' ? 'set' : 'not set'
}

// The engine seats this built-in guard only under managed settings or a Team or Enterprise plan, and then lists it.
function guardRow(plugins: PluginState['engine']['plugins']): string {
  if (plugins === undefined) return 'unknown: the engine does not list its plugins here'
  const guard = plugins.find((plugin) => plugin.name === SEC_DEFAULT)
  if (guard === undefined) return 'not seated'
  return guard.state === 'enabled' ? 'seated' : 'seated, ' + guard.state
}

function table(rows: readonly (readonly [string, string])[]): string[] {
  const width = Math.max(...rows.map(([name]) => name.length)) + 2
  return rows.map(([name, value]) => '  ' + name.padEnd(width) + value)
}

async function status($: EngineInterface, options: PluginOptions, parsed: ParseResult, receipts: Receipts): Promise<string> {
  const { config, issues } = parsed
  const [telemetry, errorReporting, modelCalls, plugins] = await Promise.all([
    $.env.get('DISABLE_TELEMETRY'),
    $.env.get('DISABLE_ERROR_REPORTING'),
    $.env.get('DISABLE_NON_ESSENTIAL_MODEL_CALLS'),
    $.state.get({ plugin: 'engine', key: 'plugins' }),
  ])
  const lines = ['Features']
  lines.push(...table(FEATURES.map((feature) => [feature.label, featureRow(config[feature.id].enabled, receipts.standing(feature.id))])))

  lines.push('', 'Keys (values are never shown)')
  lines.push(...table(SECRETS.map((key) => [key, keyRow(options, parsed, key)])))

  const judge = [config.stop_gate, config.edit_scorecard, config.plan_scorecard, config.judged_rules].flatMap((feature) =>
    feature.enabled ? [feature.judge] : [],
  )[0]
  const others: [string, string][] = [[SEC_DEFAULT, guardRow(plugins.value)]]
  if (judge !== undefined && judge.origin !== JUDGE_ORIGINS[judge.backend]) others.push(['Judge origin', judge.origin])
  lines.push('', 'Session')
  lines.push(...table(others))

  lines.push('', 'Environment')
  lines.push(
    ...table([
      ['DISABLE_TELEMETRY', telemetry ?? 'unset'],
      ['DISABLE_ERROR_REPORTING', errorReporting ?? 'unset'],
      ['DISABLE_NON_ESSENTIAL_MODEL_CALLS', modelCalls ?? 'unset'],
    ]),
  )

  lines.push('', issues.length === 0 ? 'No option problems.' : 'Option problems (each uses its default)')
  lines.push(...issues.map((issue) => '  ' + issue.key + ': ' + issue.message))
  return lines.join('\n')
}
