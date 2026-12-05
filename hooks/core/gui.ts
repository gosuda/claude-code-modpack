import type { EngineInterface, On, PluginOptions, PluginState } from 'claude-code'
import * as v from '../vendor/valibot/index.mjs'
import { JUDGE_ORIGINS, refusal, type Issue, type ModpackConfig, type ParseResult } from './config'
import { FEATURES, GROUPS, PLUGIN, SECRET_KEYS, type OptionKey, type SecretKey } from './features'
import { hiddenTools, type FeatureModules } from './install'
import type { Receipts, Standing } from './receipts'
import { startFeatures } from './start'

// Rows are keyed "<plugin>.<field>" and tools "mcp__<plugin>__<name>"; register runs before $ exists.
// <plugin> is the manifest name both for a --plugin-dir load and for a marketplace install: a live
// tool.list of each showed mcp__cc-modpack__check_diagram, while registeredBy.plugin read
// cc-modpack@inline and cc-modpack@cc-modpack (Claude Code 2.1.337).
const ROW = PLUGIN + '.'
const SEC_DEFAULT = 'cc-plugin-sec-default'

const OPTION_KEYS: readonly OptionKey[] = [
  ...FEATURES.flatMap((feature) => [feature.id, ...feature.settings]),
  ...Object.values(GROUPS).flatMap((group) => group.settings),
  ...SECRET_KEYS,
]
// The config hooks fire for every /config row, built-ins included; this matcher keeps them on the pack's own.
const ROW_KEYS: readonly string[] = OPTION_KEYS.map((key) => ROW + key)

/**
 * Whether each row shows: an add-on's switch while the feature it needs is on,
 * a feature's settings while it is on, a group's while any feature using it is on.
 */
function rowsShown(config: ModpackConfig): ReadonlyMap<string, boolean> {
  const shown = new Map<string, boolean>()
  for (const feature of FEATURES) {
    if (feature.needs !== null) shown.set(feature.id, config[feature.needs].enabled)
    const isOn = config[feature.id].enabled
    for (const key of feature.settings) shown.set(key, isOn)
    for (const group of feature.groups) {
      for (const key of GROUPS[group].settings) shown.set(key, shown.get(key) === true || isOn)
    }
  }
  return shown
}

/** The toast at session start, and at each reload, while options have problems. */
function problemsToast(count: number): string {
  const what = count === 1 ? '1 option problem. It uses' : count + ' option problems. Each uses'
  return PLUGIN + ': ' + what + ' its default. Run /modpack.'
}

/**
 * The label and description of a row whose saved value parse refused. The
 * menu shows the saved value, so both say what runs instead. The label carries
 * it too, because the menu of Claude Code 2.1.337 draws the manifest's
 * description, not this one (docs/spikes.md S4d).
 */
function refusedRow(label: string, issue: Issue): { readonly label: string; readonly description: string } {
  const value = issue.fallback === '' ? null : typeof issue.fallback === 'string' ? JSON.stringify(issue.fallback) : String(issue.fallback)
  return {
    label: label + ' (refused, using ' + (value ?? 'the default') + ')',
    description: 'Saved value refused: ' + issue.message + '. Using the default' + (value === null ? '' : ', ' + value) + '.',
  }
}

/**
 * Registers the /config hooks, the hiding of tools whose feature is not
 * running, and /modpack.
 *
 * /plugin configure saves values without config.set (docs/spikes.md S4d). A
 * row whose saved value parse refused shows, marked as refused, even while its
 * feature is off, and session start toasts the count of option problems.
 */
export function gui(on: On, options: PluginOptions, parsed: ParseResult, modules: FeatureModules, receipts: Receipts): void {
  const shown = rowsShown(parsed.config)
  const refused = new Map<string, Issue>(parsed.issues.map((issue) => [issue.key, issue]))

  on('session.start', async ($, e, next) => {
    const started = await next(e)
    $.ui.invalidate('config.describe')
    if (parsed.issues.length > 0) $.ui.toast(problemsToast(parsed.issues.length))
    await $.command.register({ name: 'modpack', description: 'Show which cc-modpack features run, and what each fell back on.' })
    await startFeatures($, parsed.config, receipts)
    // A start that failed hides its tools, and the engine may have asked for the list already.
    $.ui.invalidate('tool.list')
    return started
  })

  on('config.describe', { key: ROW_KEYS }, async ($, e, next) => {
    const field = e.key.slice(ROW.length)
    const issue = refused.get(field)
    if (issue !== undefined) return next({ ...e, ...refusedRow(e.label, issue) })
    const row = await next(e)
    return shown.get(field) === false ? { ...row, isHidden: true } : row
  })

  on('config.set', { key: ROW_KEYS }, ($, e, next) => {
    const field = e.key.slice(ROW.length)
    const reason = refusal(options, field, e.value)
    // The menu names the row, so the reason stands alone.
    return reason === undefined ? next(e) : { deny: reason }
  }).catch(($, e, next) => (next.called ? next(e) : { deny: 'cc-modpack could not check this value, so it was not saved' }))

  // A switch-off reload keeps a registered tool listed (docs/spikes.md S4e); dropping it here removes it.
  on('tool.list', async ($, e, next) => {
    const listed = await next(e)
    if (listed.value === undefined) return listed
    const hidden = new Set([...hiddenTools(parsed.config, modules, receipts)].map((tool) => 'mcp__' + PLUGIN + '__' + tool))
    return { value: listed.value.filter((tool) => !hidden.has(tool.name)) }
  }).catch(($, e, next) => next(e))

  on('command.run', { command: 'modpack' }, async ($) => ({
    text: await status($, options, parsed, receipts),
    isTextDisplayOnly: true,
  })).catch(() => ({ text: 'cc-modpack could not build its status.', isTextDisplayOnly: true }))
}

function featureRow(isOn: boolean, standing: Standing): string {
  if (!isOn) return 'off'
  switch (standing.kind) {
    case 'running': {
      const head = standing.note === null ? 'on' : 'on: ' + standing.note
      if (standing.fallbacks.length === 0) return head
      const more = standing.dropped > 0 ? ' (and ' + standing.dropped + ' later notes)' : ''
      return head + ', fell back: ' + standing.fallbacks.join('; ') + more
    }
    case 'failed':
      return 'failed: ' + standing.reason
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

/**
 * A warning while CLAUDE_CODE_ATTRIBUTION_HEADER is 0 and a feature that calls
 * $.model.complete is on: Claude Code 2.1.337 then answered every plugin model
 * call with HTTP 429. The setting is the person's; the pack never changes it.
 */
function attributionWarning(header: string | undefined, config: ModpackConfig): string | undefined {
  if (header !== '0') return undefined
  const blocked = FEATURES.filter((feature) => (feature.id === 'decision_memory' || feature.id === 'omfg') && config[feature.id].enabled)
  if (blocked.length === 0) return undefined
  const names = blocked.map((feature) => feature.label).join(' and ')
  return 'CLAUDE_CODE_ATTRIBUTION_HEADER is 0: in Claude Code 2.1.337 plugin model calls then fail with HTTP 429, so ' + names + ' cannot run'
}

const PluginConfigs = v.object({ pluginConfigs: v.record(v.string(), v.unknown()) })
const SETTINGS_FILES = { project: '.claude/settings.json', local: '.claude/settings.local.json' } as const

/**
 * A warning when project or local settings hold options for this pack: the
 * engine reads plugin options only from user, --settings and managed
 * settings (docs/spikes.md S9). It never quotes a value from the file.
 */
async function strayOptions($: EngineInterface, source: keyof typeof SETTINGS_FILES): Promise<string | undefined> {
  const where = source + ' settings (' + SETTINGS_FILES[source] + ')'
  let settings: unknown
  try {
    settings = await $.settings.read({ source })
  } catch {
    return where + ' could not be read, so options there were not checked'
  }
  const read = v.safeParse(PluginConfigs, settings)
  if (!read.success) return undefined
  const isStray = Object.keys(read.output.pluginConfigs).some((key) => key === PLUGIN || key.startsWith(PLUGIN + '@'))
  return isStray ? where + ' hold ' + PLUGIN + ' options, which the engine ignores there; set them in /config' : undefined
}

async function status($: EngineInterface, options: PluginOptions, parsed: ParseResult, receipts: Receipts): Promise<string> {
  const { config, issues } = parsed
  const [telemetry, errorReporting, modelCalls, codeMode, attribution, plugins, project, local] = await Promise.all([
    $.env.get('DISABLE_TELEMETRY'),
    $.env.get('DISABLE_ERROR_REPORTING'),
    $.env.get('DISABLE_NON_ESSENTIAL_MODEL_CALLS'),
    $.env.get('CLAUDE_CODE_EXPERIMENTAL_CODE_MODE'),
    $.env.get('CLAUDE_CODE_ATTRIBUTION_HEADER'),
    $.state.get({ plugin: 'engine', key: 'plugins' }),
    strayOptions($, 'project'),
    strayOptions($, 'local'),
  ])
  const lines = ['Features']
  lines.push(...table(FEATURES.map((feature) => [feature.label, featureRow(config[feature.id].enabled, receipts.standing(feature.id))])))

  lines.push('', 'Keys (values are never shown)')
  lines.push(...table(SECRET_KEYS.map((key) => [key, keyRow(options, parsed, key)])))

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
      ['CLAUDE_CODE_EXPERIMENTAL_CODE_MODE', codeMode ?? 'unset'],
    ]),
  )
  // The engine does not tell a plugin whether Code Mode is in effect.
  lines.push('  The Code Mode row shows the variable, not this session: claude -p runs without Code Mode whatever it says.')

  const warnings = [project, local, attributionWarning(attribution, config)].flatMap((line) => (line === undefined ? [] : [line]))
  if (warnings.length > 0) lines.push('', 'Warnings', ...warnings.map((line) => '  ' + line))

  lines.push('', issues.length === 0 ? 'No option problems.' : 'Option problems (each uses its default)')
  lines.push(...issues.map((issue) => '  ' + issue.key + ': ' + issue.message))
  return lines.join('\n')
}
