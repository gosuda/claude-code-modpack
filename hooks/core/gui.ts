import type { EngineInterface, On, PluginOptions, PluginState } from 'claude-code'
import * as v from '../vendor/valibot/index.mjs'
import { JUDGE_ORIGINS, refusal, type Issue, type ModpackConfig, type ParseResult, type Provider } from './config'
import { FEATURES, GROUPS, PLUGIN, SECRET_KEYS, type OptionKey, type SecretKey } from './features'
import { hiddenTools, type FeatureContext, type FeatureModules } from './install'
import { ask, type JudgeClient } from './judge'
import { KEY_VARIABLES, ROUTE_KEY_FIELDS, readEnvKeys, readKeyVariable, type KeyRead, type KeyVariable } from './key-variable'
import type { Questions } from './judge.lib'
import { oneLine, type Receipts, type Standing } from './receipts'
import { CATALOG, type Router } from './routes'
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
 * running, and /modpack. `ctx` is the load's install context: /modpack probe
 * calls the judge and the routes it holds.
 *
 * /plugin configure saves values without config.set (docs/spikes.md S4d). A
 * row whose saved value parse refused shows, marked as refused, even while its
 * feature is off, and session start toasts the count of option problems.
 */
export function gui(on: On, options: PluginOptions, parsed: ParseResult, modules: FeatureModules, receipts: Receipts, ctx: FeatureContext): void {
  const shown = rowsShown(parsed.config)
  const refused = new Map<string, Issue>(parsed.issues.map((issue) => [issue.key, issue]))

  on('session.start', async ($, e, next) => {
    const started = await next(e)
    $.ui.invalidate('config.describe')
    if (parsed.issues.length > 0) $.ui.toast(problemsToast(parsed.issues.length))
    await $.command.register({
      name: 'modpack',
      description: 'Show which cc-modpack features run, and what each fell back on. /modpack keys opens the key screen; /modpack probe makes one paid call to each judge and provider in use.',
      argumentHint: '[keys|probe]',
    })
    // Before the starts, so Secret masking's masker and the outbound gate hold the keys from the variables.
    await readEnvKeys($, ctx.env)
    const keyless = neededKeyless(parsed.config, ctx)
    if (keyless.length > 0) $.ui.toast(PLUGIN + ': no usable key for ' + keyless.join(', ') + '. Run /modpack keys, or set ' + keyless.map((name) => NEEDED_VARIABLE[name]).join(', ') + '.')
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

  // Plain /modpack only reads; /modpack probe alone calls out, after the person confirms.
  on('command.run', { command: 'modpack' }, async ($, e) => ({
    text: isProbe(e.args) ? await probe($, probeTargets(parsed.config, ctx)) : isKeys(e.args) ? openKeys($) : await status($, options, parsed, receipts, ctx),
    isTextDisplayOnly: true,
  })).catch(($, e) => ({
    text: isProbe(e.args) ? 'cc-modpack could not finish the probe.' : isKeys(e.args) ? 'cc-modpack could not open the key screen. ' + TYPE_CONFIGURE : 'cc-modpack could not build its status.',
    isTextDisplayOnly: true,
  }))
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

function fieldRow(options: PluginOptions, parsed: ParseResult, key: SecretKey): string {
  if (parsed.issues.some((issue) => issue.key === key)) return 'set, not usable'
  const raw = options[key]
  return typeof raw === 'string' && raw.trim() !== '' ? 'set' : 'not set'
}

/** A key's row: its field, and its own variable while the key is in use. */
function keyRow(options: PluginOptions, parsed: ParseResult, key: SecretKey, variable: KeyVariable | null): string {
  const field = fieldRow(options, parsed, key)
  const read = variable?.read ?? null
  if (read === null) return field
  switch (read.kind) {
    case 'set':
      return '$' + KEY_VARIABLES[key] + ' is set; its key is used'
    case 'unset':
      return field === 'set' ? 'set' : field + ': run /modpack keys, or set ' + KEY_VARIABLES[key]
    case 'failed':
      return field + '; ' + read.reason
    case 'unnamed':
      return field
    default: {
      const unknown: never = read
      return unknown
    }
  }
}

/** The judge key variable's row: whether its key is in use, never the key. */
function variableRow(name: string, read: KeyRead): string {
  switch (read.kind) {
    case 'unnamed':
      return 'not named'
    case 'unset':
      return '$' + name + ' is not set; the key field is used'
    case 'set':
      return '$' + name + ' is set; its key is used'
    case 'failed':
      return read.reason + '; the key field is used'
    default: {
      const unknown: never = read
      return unknown
    }
  }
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

async function status($: EngineInterface, options: PluginOptions, parsed: ParseResult, receipts: Receipts, ctx: FeatureContext): Promise<string> {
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
  lines.push(...table(SECRET_KEYS.map((key) => [key, keyRow(options, parsed, key, ctx.env.variable(key))])))

  const judge = [config.stop_gate, config.edit_scorecard, config.plan_scorecard, config.judged_rules].flatMap((feature) =>
    feature.enabled ? [feature.judge] : [],
  )[0]
  const others: [string, string][] = [[SEC_DEFAULT, guardRow(plugins.value)]]
  if (judge !== undefined && judge.origin !== JUDGE_ORIGINS[judge.backend]) others.push(['Judge origin', judge.origin])
  if (ctx.env.judge.name !== null) others.push(['Judge key variable', variableRow(ctx.env.judge.name, await readKeyVariable($, ctx.env.judge))])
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

// /modpack probe

const CONFIRM = 'Make the calls'
const CANCEL = 'Cancel'
const NOT_CALLED = 'Nothing was called.'
// The probe's own fixed words: no text of the session leaves with them.
const PROBE_STATE = { probe: 'This is a connection check from the cc-modpack plugin.' } as const
const PROBE_QUESTIONS: Questions = { probe: { type: 'noul', instructions: 'Is the text in `probe` a connection check?' } }
// Room for a model that thinks before it answers; still a tiny call.
const PROBE_ASK = { prompt: 'Reply with the word ok.', maxTokens: 256, timeoutMs: 30_000 } as const
const isProvider = (key: string): key is Provider => Object.hasOwn(CATALOG, key)
const PROVIDERS: readonly Provider[] = Object.keys(CATALOG).filter(isProvider)

function isProbe(args: string): boolean {
  return args.trim() === 'probe'
}

function isKeys(args: string): boolean {
  return args.trim() === 'keys'
}

// /modpack keys

// The marketplace install's id, as the README's configure line names it.
const CONFIGURE = 'configure ' + PLUGIN + '@' + PLUGIN
const TYPE_CONFIGURE = 'Type /plugin ' + CONFIGURE + ' to enter your keys.'

/**
 * /modpack keys: runs /plugin configure for the pack, unawaited, since the
 * engine runs a command once the session is idle, after this one ends. No
 * plugin can write a sensitive option itself: $.config.set leaves such a
 * field to its dialog. A run that fails leaves a toast with the command.
 */
function openKeys($: EngineInterface): string {
  $.command.run({ command: 'plugin', args: CONFIGURE }).catch(() => {
    $.ui.toast(PLUGIN + ': the key screen did not open. ' + TYPE_CONFIGURE)
  })
  return [
    'Opening /plugin ' + CONFIGURE + '. The key fields come first: enter a key, leave the other fields as they are, and save. Then run /modpack to check it.',
    'Keys can come from environment variables instead: ' + Object.values(KEY_VARIABLES).join(', ') + '.',
  ].join('\n')
}

/** The judge's name in /modpack rows, by backend. */
const JUDGE_NAMES = { typesafe: 'Judge (TypeSafe)', openrouter: 'Judge (OpenRouter)' } as const
/** Each name neededKeyless gives, with the variable that would hold its key. */
const NEEDED_VARIABLE: { readonly [name: string]: string } = {
  [JUDGE_NAMES.typesafe]: KEY_VARIABLES.typesafe_key,
  [JUDGE_NAMES.openrouter]: KEY_VARIABLES.openrouter_key,
  ...Object.fromEntries(PROVIDERS.map((provider) => [CATALOG[provider].name, KEY_VARIABLES[ROUTE_KEY_FIELDS[provider]]])),
}

/**
 * What a switched-on feature cannot do without, with no usable key: the
 * judge, each provider a Subagent routing route names, and Ask model's
 * default route. Ask model's other routes are optional, so they never toast.
 */
function neededKeyless(config: ModpackConfig, ctx: FeatureContext): readonly string[] {
  const names: string[] = []
  const { judge, routes } = ctx
  if (judge !== undefined && judge.key === null) names.push(JUDGE_NAMES[judge.settings.backend])
  if (routes === undefined) return names
  const routing = config.subagent_routing
  const needed = new Set<string>(routing.enabled ? [routing.explore, routing.plan, routing.general, ...routing.extra.map((entry) => entry.route)] : [])
  if (config.ask_model.enabled) needed.add(config.ask_model.defaultRoute)
  for (const provider of PROVIDERS) if (needed.has(provider) && routes.key(provider) === null) names.push(CATALOG[provider].name)
  return names
}

/** One backend a switched-on feature uses: the judge, or a provider route. */
type Target =
  | { readonly kind: 'judge'; readonly name: string; readonly judge: JudgeClient }
  | { readonly kind: 'route'; readonly name: string; readonly provider: Provider; readonly routes: Router }

/** The backends the probe calls, each with a usable key, and the names of those in use that have none. */
type Targets = { readonly calls: readonly Target[]; readonly keyless: readonly string[] }

/**
 * The backends the switched-on features use: the judge while a judge feature
 * is on; every provider while Ask model is on, since a call may name any;
 * and each provider a Subagent routing route names.
 */
function probeTargets(config: ModpackConfig, ctx: FeatureContext): Targets {
  const calls: Target[] = []
  const keyless: string[] = []
  const { judge, routes } = ctx
  if (judge !== undefined) {
    const name = JUDGE_NAMES[judge.settings.backend]
    if (judge.key === null) keyless.push(name)
    else calls.push({ kind: 'judge', name, judge })
  }
  const routing = config.subagent_routing
  const routed = new Set(routing.enabled ? [routing.explore, routing.plan, routing.general, ...routing.extra.map((entry) => entry.route)] : [])
  const settings = config.ask_model.enabled ? config.ask_model.routes : routing.enabled ? routing.routes : null
  if (settings === null || routes === undefined) return { calls, keyless }
  for (const provider of PROVIDERS) {
    if (!config.ask_model.enabled && !routed.has(provider)) continue
    const name = CATALOG[provider].name
    if (routes.key(provider) === null) keyless.push(name)
    else calls.push({ kind: 'route', name, provider, routes })
  }
  return { calls, keyless }
}

/**
 * /modpack probe: after the person confirms, one call to each backend in
 * `targets`, all at once, and one row for each: ok with its time and the
 * model that answered, or the cause it failed. A backend in use with no key
 * gets a row and no call. Each call goes through the judge's or the routes'
 * own client, which passes the text through the outbound gate and checks the
 * answer. A judge that answers HTTP 401 or 403 stops for the load, as it does
 * for any call. It never calls a usage or quota endpoint.
 */
async function probe($: EngineInterface, targets: Targets): Promise<string> {
  const { calls, keyless } = targets
  if (calls.length === 0) {
    const why = keyless.length === 0 ? 'no switched-on feature calls a judge or a provider' : 'no usable key is set for ' + keyless.join(', ')
    return 'Nothing to probe: ' + why + '. ' + NOT_CALLED
  }
  const names = calls.map((target) => target.name).join(', ')
  const question = (calls.length === 1 ? 'Make one call, to ' : 'Make ' + calls.length + ' calls, one each to ') + names + '? Each may cost money.'
  let answer: string
  try {
    answer = await $.ui.ask(question, { options: [CONFIRM, CANCEL], header: '/modpack' })
  } catch {
    // $.ui.ask rejects when dismissed, and in a -p run, where no surface is drawn.
    const surfaces = await $.session.surfaces()
    return surfaces.length === 0 ? 'The probe needs your go-ahead, and this run cannot ask for it (claude -p). ' + NOT_CALLED : 'Not confirmed. ' + NOT_CALLED
  }
  if (answer !== CONFIRM) return 'Not confirmed. ' + NOT_CALLED
  const rows = await Promise.all(calls.map((target) => probeOne($, target)))
  const unasked = keyless.map((name) => [name, 'not called: no usable key is set'] as const)
  return ['Probe: one call to each judge and provider in use', ...table([...rows, ...unasked])].join('\n')
}

/** One backend's row: ok, how long the call took and the model that answered; or the cause it failed. */
async function probeOne($: EngineInterface, target: Target): Promise<readonly [string, string]> {
  const started = await $.clock.now()
  const took = async (): Promise<string> => Math.round((await $.clock.now()) - started) + ' ms'
  switch (target.kind) {
    case 'judge': {
      const answer = await ask($, target.judge, PROBE_STATE, PROBE_QUESTIONS)
      if (answer.kind === 'unavailable') return [target.name, 'failed: ' + answer.reason]
      return [target.name, 'ok in ' + (await took()) + ', answered by ' + answer.model]
    }
    case 'route': {
      const done = await target.routes.complete((url, init) => $.http.fetch(url, init), target.provider, PROBE_ASK)
      if (done.kind === 'failed') return [target.name, 'failed: ' + done.reason]
      // The provider writes the model id: one line, as Ask model shows it.
      const model = oneLine(done.model)
      return [target.name, 'ok in ' + (await took()) + ', answered by ' + (model === '' ? 'a model it did not name' : model)]
    }
    default: {
      const unknown: never = target
      return unknown
    }
  }
}
