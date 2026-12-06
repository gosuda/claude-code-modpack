import * as v from '../vendor/valibot/index.mjs'
import { RE2JS } from '../vendor/re2js/index.js'
import { FEATURES, SECRET_KEYS, type FeatureId, type OptionKey, type SecretKey } from './features'

/** An API key. It prints as "[secret]", so a config written into a receipt or a log never carries one. */
export class Secret {
  readonly #value: string

  constructor(value: string) {
    this.#value = value
  }

  reveal(): string {
    return this.#value
  }

  toJSON(): string {
    return '[secret]'
  }

  toString(): string {
    return '[secret]'
  }
}

const BACKENDS = ['typesafe', 'openrouter'] as const
// TypeSafe's origin is the reflector's official judge (dstack-reflector scripts/codex-reflector.py, _JUDGE_OFFICIAL_BASE_URL).
export const JUDGE_ORIGINS = { typesafe: 'https://api.typesafe.ai', openrouter: 'https://openrouter.ai' } as const
const PROVIDERS = ['minimax', 'moonshot', 'zai', 'deepseek', 'openrouter'] as const
const ROUTES = ['claude', 'minimax', 'moonshot', 'zai', 'deepseek', 'openrouter'] as const
const AGENT_MODELS = ['inherit', 'haiku', 'sonnet', 'opus'] as const
const COMPLETION_MODELS = ['haiku', 'sonnet', 'opus'] as const
const CADENCES = ['each-edit', 'turn-end'] as const
const PRIORITIES = ['P0', 'P1', 'P2', 'P3'] as const
const INTERRUPT_MODES = ['tool-only', 'never'] as const
const REPEAT_MODES = ['once', 'after-gap'] as const
const WEIGHTS = ['auto', 'light', 'medium', 'heavy'] as const
const SEVERITIES = ['nit', 'concern', 'blocker'] as const
const ENGINES = ['d2', 'nomnoml'] as const
const D2_LAYOUTS = ['dagre', 'elk'] as const
const MERMAID_POLICIES = ['block', 'steer'] as const
const OWN_ROUTE_ROWS: readonly string[] = ['Explore', 'Plan', 'general-purpose']

export type JudgeBackend = (typeof BACKENDS)[number]
export type Provider = (typeof PROVIDERS)[number]
export type Route = (typeof ROUTES)[number]
export type AgentModel = (typeof AGENT_MODELS)[number]
export type Severity = (typeof SEVERITIES)[number]

export type Judge = {
  readonly backend: JudgeBackend
  readonly model: string
  /** judge_base_url when set, else the backend's own origin. */
  readonly origin: string
  /** The backend's key field. A key from keyVariable, once read, takes its place (core/key-variable.ts). */
  readonly key: Secret | null
  /** judge_key_variable: the environment variable to read the key from, or null. */
  readonly keyVariable: string | null
}

/** `model: null` means the provider catalog's default model. */
export type ProviderRoute = { readonly model: string | null; readonly key: Secret | null }
export type Routes = { readonly [P in Provider]: ProviderRoute }
export type ExtraRoute = { readonly agentType: string; readonly route: Route }

/** `path` is relative to `root`, joined by "/", with no "." or ".." segment; "" is the root itself. */
export type ConfigPath = { readonly root: 'project' | 'home' | 'absolute'; readonly path: string }

export type Settings = {
  readonly stop_gate: { readonly judge: Judge }
  readonly edit_scorecard: { readonly judge: Judge; readonly cadence: (typeof CADENCES)[number] }
  readonly plan_scorecard: { readonly judge: Judge }
  readonly priority_review: {
    readonly minPriority: (typeof PRIORITIES)[number]
    readonly maxReviewers: number
    readonly reviewerModel: AgentModel
  }
  readonly stream_rules: {
    readonly interruptMode: (typeof INTERRUPT_MODES)[number]
    readonly repeatMode: (typeof REPEAT_MODES)[number]
    readonly repeatGap: number
    readonly ruleDirs: readonly ConfigPath[]
  }
  readonly judged_rules: { readonly judge: Judge; readonly threshold: number; readonly ruleDirs: readonly ConfigPath[] }
  readonly omfg: { readonly ruleDir: ConfigPath }
  readonly model_tuning: { readonly weight: (typeof WEIGHTS)[number] }
  readonly decision_memory: {
    readonly extractModel: (typeof COMPLETION_MODELS)[number]
    readonly minPromptLength: number
    readonly consolidateMinutes: number
    readonly injectionTokenLimit: number
  }
  readonly turn_watchdog: {
    readonly interval: number
    readonly model: AgentModel
    readonly minSeverity: Severity
    readonly maxNotes: number
    readonly immuneTurns: number
  }
  readonly subagent_routing: {
    readonly explore: Route
    readonly plan: Route
    readonly general: Route
    readonly extra: readonly ExtraRoute[]
    readonly routes: Routes
  }
  readonly ask_model: { readonly defaultRoute: Provider; readonly routes: Routes }
  readonly loop_guard: { readonly limit: number }
  readonly diagrams: {
    readonly engine: (typeof ENGINES)[number]
    readonly d2Layout: (typeof D2_LAYOUTS)[number]
    readonly d2Theme: number
    readonly mermaidPolicy: (typeof MERMAID_POLICIES)[number]
    readonly mermaidExemptPaths: readonly ConfigPath[]
  }
  readonly diagram_check: { readonly checkWrittenFiles: boolean; readonly d2Layout: (typeof D2_LAYOUTS)[number] }
  readonly privacy: { readonly analyticsOff: boolean; readonly errorReportingOff: boolean }
  readonly secret_masking: {
    readonly extraPatterns: readonly RE2JS[]
    readonly minLength: number
    readonly showLabels: boolean
  }
}

export type Off = { readonly enabled: false }
export type FeatureConfig<K extends FeatureId> = Off | ({ readonly enabled: true } & Settings[K])
export type ModpackConfig = { readonly [K in FeatureId]: FeatureConfig<K> }

/**
 * A field that fell back to its default, and why. The message never quotes an
 * API key or a base URL. `fallback` is the default as plugin.json declares it.
 */
export type Issue = { readonly key: OptionKey; readonly message: string; readonly fallback: boolean | number | string }
/** approvedKeyVariables: the key fields whose own variable key_variables approves. */
export type ParseResult = { readonly config: ModpackConfig; readonly approvedKeyVariables: readonly SecretKey[]; readonly issues: readonly Issue[] }

type Parsed<T> = { readonly ok: true; readonly value: T } | { readonly ok: false; readonly reason: string }
type Field<T> = { readonly declared: boolean | number | string; readonly fallback: T; readonly parse: (raw: unknown) => Parsed<T> }

const ok = <T>(value: T): Parsed<T> => ({ ok: true, value })
const no = (reason: string): Parsed<never> => ({ ok: false, reason })
const quote = (text: string): string => JSON.stringify(text)
const MAX_ENTRIES = 32

function field<S extends v.GenericSchema>(fallback: boolean | number | string, schema: S): Field<v.InferOutput<S>> {
  return {
    declared: fallback,
    fallback: v.parse(schema, fallback),
    parse: (raw) => {
      const result = v.safeParse(schema, raw)
      return result.success ? ok(result.output) : no(result.issues[0].message)
    },
  }
}

const toggle = v.boolean('must be on or off')

function choice<const T extends readonly [string, ...string[]]>(options: T) {
  return v.picklist(options, `must be one of: ${options.join(', ')}`)
}

function whole(min: number, max: number) {
  const message = `must be a whole number from ${min} to ${max}`
  return v.pipe(v.number(message), v.integer(message), v.minValue(min, message), v.maxValue(max, message))
}

function text<T>(grammar: (raw: string) => Parsed<T>) {
  return v.pipe(
    v.string('must be text'),
    v.rawTransform<string, T>(({ dataset, addIssue, NEVER }) => {
      const result = grammar(dataset.value)
      if (result.ok) return result.value
      addIssue({ message: result.reason })
      return NEVER
    }),
  )
}

function entries(raw: string, separator: RegExp): readonly string[] {
  return raw
    .split(separator)
    .map((entry) => entry.trim())
    .filter((entry) => entry !== '')
}

const MODEL_ID = /^[A-Za-z0-9][A-Za-z0-9._:/@+-]{0,127}$/

function modelId(raw: string): Parsed<string> {
  const id = raw.trim()
  return MODEL_ID.test(id) ? ok(id) : no('must be a model id: up to 128 letters, digits and . _ : / @ + -')
}

function catalogModel(raw: string): Parsed<string | null> {
  return raw.trim() === '' ? ok(null) : modelId(raw)
}

export function secret(raw: string): Parsed<Secret | null> {
  const key = raw.trim()
  if (key === '') return ok(null)
  return /^[\x21-\x7e]{1,1024}$/.test(key) ? ok(new Secret(key)) : no('is not a usable key: use printable ASCII with no spaces')
}

function variableName(raw: string): Parsed<string | null> {
  const name = raw.trim()
  if (name === '') return ok(null)
  return /^[A-Za-z_][A-Za-z0-9_]{0,127}$/.test(name) ? ok(name) : no('must be a variable name: a letter or _, then letters, digits and _')
}

/**
 * Each key field's own environment variable. While the variable is approved
 * (key_variables) and holds a usable key, it is used in place of the field.
 * Each name is also the label of its key in the outbound gate's placeholder
 * and Secret masking's name.
 */
export const KEY_VARIABLES: { readonly [K in SecretKey]: string } = {
  typesafe_key: 'TYPESAFE_API_KEY',
  openrouter_key: 'OPENROUTER_API_KEY',
  minimax_key: 'MINIMAX_API_KEY',
  moonshot_key: 'MOONSHOT_API_KEY',
  zai_key: 'ZAI_API_KEY',
  deepseek_key: 'DEEPSEEK_API_KEY',
}

/** key_variables: the key fields whose own variable the person approved, by the variable's name. */
function approvedVariables(raw: string): Parsed<readonly SecretKey[]> {
  const names = raw.split(/[\s,]+/).filter((name) => name !== '')
  const fields: SecretKey[] = []
  for (const name of names) {
    const field = SECRET_KEYS.find((key) => KEY_VARIABLES[key] === name)
    if (field === undefined) return no('must list only these variables, separated by commas: ' + Object.values(KEY_VARIABLES).join(', '))
    if (!fields.includes(field)) fields.push(field)
  }
  return ok(fields)
}

function judgeOrigin(raw: string): Parsed<string | null> {
  const text = raw.trim()
  if (text === '') return ok(null)
  if (!/^[\x21-\x7e]+$/.test(text)) return no('must be plain ASCII with no spaces')
  // The URL parser reads "https:host" as https://host, so the text itself must spell "https://".
  if (!/^https:\/\//i.test(text)) return no('must start with https://')
  let url: URL
  try {
    url = new URL(text)
  } catch {
    return no('is not a URL')
  }
  if (url.username !== '' || url.password !== '' || url.port !== '' || url.pathname !== '/' || url.search !== '' || url.hash !== '') {
    return no('must be a bare origin, with no user, path, query, fragment or port other than 443')
  }
  const host = url.hostname.replace(/\.$/, '')
  if (host.split('.').some((label) => label === '')) return no('must name a host')
  return ok(`https://${host}`)
}

function configPath(raw: string, isRelativeAllowed: boolean): Parsed<ConfigPath> {
  if (/[\x00-\x1f\x7f]/.test(raw)) return no('has a control character')
  if (raw.includes('\\') || /^[A-Za-z]:/.test(raw)) return no('must be a POSIX path')
  let root: ConfigPath['root']
  let rest: string
  if (raw === '~' || raw.startsWith('~/')) {
    root = 'home'
    rest = raw.slice(1)
  } else if (raw.startsWith('~')) {
    return no('names another user; only ~/ is supported')
  } else if (raw.startsWith('/')) {
    root = 'absolute'
    rest = raw
  } else if (isRelativeAllowed) {
    root = 'project'
    rest = raw
  } else {
    return no('must start with / or ~/')
  }
  const segments: string[] = []
  for (const segment of rest.split('/')) {
    if (segment === '' || segment === '.') continue
    if (segment !== '..') {
      segments.push(segment)
      continue
    }
    if (segments.pop() === undefined) return no('climbs above its root')
  }
  return ok({ root, path: segments.join('/') })
}

function singlePath(raw: string): Parsed<ConfigPath> {
  const text = raw.trim()
  return text === '' ? no('is empty') : configPath(text, true)
}

function pathList(isRelativeAllowed: boolean): (raw: string) => Parsed<readonly ConfigPath[]> {
  return (raw) => {
    const items = entries(raw, /,/)
    if (items.length > MAX_ENTRIES) return no(`lists more than ${MAX_ENTRIES} paths`)
    const paths: ConfigPath[] = []
    for (const item of items) {
      const result = configPath(item, isRelativeAllowed)
      if (!result.ok) return no(`entry ${quote(item)} ${result.reason}`)
      paths.push(result.value)
    }
    return ok(paths)
  }
}

const AGENT_TYPE = /^[A-Za-z0-9_.-]{1,64}(?::[A-Za-z0-9_.-]{1,64})?$/

function routeTable(raw: string): Parsed<readonly ExtraRoute[]> {
  const items = entries(raw, /,/)
  if (items.length > MAX_ENTRIES) return no(`lists more than ${MAX_ENTRIES} routes`)
  const table: ExtraRoute[] = []
  for (const item of items) {
    const at = item.indexOf('=')
    if (at < 0) return no(`entry ${quote(item)} must read type=route`)
    const agentType = item.slice(0, at).trim()
    const name = item.slice(at + 1).trim()
    if (!AGENT_TYPE.test(agentType)) return no(`${quote(agentType)} is not an agent type name`)
    const ownRow = OWN_ROUTE_ROWS.find((row) => row.toLowerCase() === agentType.toLowerCase())
    if (ownRow !== undefined) return no(`${ownRow} has its own row`)
    if (table.some((entry) => entry.agentType.toLowerCase() === agentType.toLowerCase())) return no(`${agentType} is listed twice`)
    const route = ROUTES.find((r) => r === name)
    if (route === undefined) return no(`${quote(name)} is not a route; use one of: ${ROUTES.join(', ')}`)
    table.push({ agentType, route })
  }
  return ok(table)
}

// A pattern that matches empty text somewhere would mask between characters. Each
// zero-width form (^, $, \b, \B, an empty alternative) holds somewhere in these.
const EMPTY_PROBES: readonly string[] = ['', 'Az09 aZ 90 .,;:!?\'"`~@#$%^&*()[]{}<>/\\|-_+= end']

function matchesEmpty(pattern: RE2JS, text: string): boolean {
  const matcher = pattern.matcher(text)
  while (matcher.find()) {
    if (matcher.start() === matcher.end()) return true
  }
  return false
}

function patternList(raw: string): Parsed<readonly RE2JS[]> {
  const items = entries(raw, /\s+/)
  if (items.length > MAX_ENTRIES) return no(`lists more than ${MAX_ENTRIES} patterns`)
  const patterns: RE2JS[] = []
  for (const [index, item] of items.entries()) {
    const n = index + 1
    if (item.length > 512) return no(`pattern ${n} is longer than 512 characters`)
    let pattern: RE2JS
    try {
      pattern = RE2JS.compile(item)
      if (EMPTY_PROBES.some((probe) => matchesEmpty(pattern, probe))) return no(`pattern ${n} matches empty text`)
    } catch {
      return no(`pattern ${n} is not a valid RE2 pattern`)
    }
    patterns.push(pattern)
  }
  return ok(patterns)
}

const DECLARED = {
  stop_gate: field(false, toggle),
  judge_backend: field('typesafe', choice(BACKENDS)),
  judge_model: field('jev-1.14.0', text(modelId)),
  judge_base_url: field('', text(judgeOrigin)),
  judge_key_variable: field('', text(variableName)),
  key_variables: field('', text(approvedVariables)),
  edit_scorecard: field(false, toggle),
  edit_scorecard_cadence: field('each-edit', choice(CADENCES)),
  plan_scorecard: field(false, toggle),
  priority_review: field(false, toggle),
  priority_review_min_priority: field('P3', choice(PRIORITIES)),
  priority_review_max_reviewers: field(16, whole(1, 16)),
  priority_review_reviewer_model: field('inherit', choice(AGENT_MODELS)),
  stream_rules: field(false, toggle),
  stream_rules_interrupt_mode: field('tool-only', choice(INTERRUPT_MODES)),
  stream_rules_repeat_mode: field('once', choice(REPEAT_MODES)),
  stream_rules_repeat_gap: field(10, whole(1, 1000)),
  rules_dirs: field('.agents/rules, ~/.agents/rules', text(pathList(true))),
  judged_rules: field(false, toggle),
  judged_rules_threshold: field(
    0.7,
    v.pipe(
      v.number('must be a number above 0 and at most 1'),
      v.check((n) => n > 0 && n <= 1, 'must be a number above 0 and at most 1'),
    ),
  ),
  omfg: field(false, toggle),
  omfg_rule_dir: field('.agents/rules', text(singlePath)),
  model_tuning: field(false, toggle),
  model_tuning_weight: field('auto', choice(WEIGHTS)),
  decision_memory: field(false, toggle),
  decision_memory_extract_model: field('haiku', choice(COMPLETION_MODELS)),
  decision_memory_min_prompt_length: field(16, whole(1, 10_000)),
  decision_memory_consolidate_minutes: field(5, whole(1, 1440)),
  decision_memory_injection_token_limit: field(15_000, whole(100, 50_000)),
  turn_watchdog: field(false, toggle),
  turn_watchdog_interval: field(1, whole(1, 100)),
  turn_watchdog_model: field('sonnet', choice(AGENT_MODELS)),
  turn_watchdog_min_severity: field('concern', choice(SEVERITIES)),
  turn_watchdog_max_notes: field(4, whole(1, 32)),
  turn_watchdog_immune_turns: field(3, whole(0, 100)),
  subagent_routing: field(false, toggle),
  subagent_routing_explore_route: field('claude', choice(ROUTES)),
  subagent_routing_plan_route: field('claude', choice(ROUTES)),
  subagent_routing_general_route: field('claude', choice(ROUTES)),
  subagent_routing_extra_routes: field('', text(routeTable)),
  routes_minimax_model: field('', text(catalogModel)),
  routes_moonshot_model: field('', text(catalogModel)),
  routes_zai_model: field('', text(catalogModel)),
  routes_deepseek_model: field('', text(catalogModel)),
  routes_openrouter_model: field('', text(catalogModel)),
  ask_model: field(false, toggle),
  ask_model_default_route: field('openrouter', choice(PROVIDERS)),
  loop_guard: field(false, toggle),
  loop_guard_limit: field(4, whole(1, 100)),
  diagrams: field(false, toggle),
  diagrams_default_engine: field('d2', choice(ENGINES)),
  diagrams_d2_layout: field('dagre', choice(D2_LAYOUTS)),
  diagrams_d2_theme: field(0, whole(0, 999)),
  diagrams_mermaid_policy: field('block', choice(MERMAID_POLICIES)),
  diagrams_mermaid_exempt_paths: field('', text(pathList(false))),
  diagram_check: field(false, toggle),
  diagram_check_written_files: field(false, toggle),
  privacy: field(false, toggle),
  privacy_analytics_off: field(true, toggle),
  privacy_error_reporting_off: field(true, toggle),
  secret_masking: field(false, toggle),
  secret_masking_extra_patterns: field('', text(patternList)),
  secret_masking_min_length: field(8, whole(4, 256)),
  secret_masking_show_labels: field(true, toggle),
  typesafe_key: field('', text(secret)),
  openrouter_key: field('', text(secret)),
  minimax_key: field('', text(secret)),
  moonshot_key: field('', text(secret)),
  zai_key: field('', text(secret)),
  deepseek_key: field('', text(secret)),
} satisfies { readonly [K in OptionKey]: Field<unknown> }

type Values = { readonly [K in OptionKey]: (typeof DECLARED)[K]['fallback'] }
const FIELDS: { readonly [K in OptionKey]: Field<Values[K]> } = DECLARED
const OFF: Off = { enabled: false }

/**
 * Reads the plugin's options into a config. A missing value takes its default;
 * a bad one takes its default and adds an issue. It never throws.
 */
export function parse(options: Readonly<Record<string, unknown>>): ParseResult {
  const issues: Issue[] = []
  const read = <K extends OptionKey>(key: K): Values[K] => {
    const spec = FIELDS[key]
    const raw = options[key]
    if (raw === undefined) return spec.fallback
    const result = spec.parse(raw)
    if (result.ok) return result.value
    issues.push({ key, message: result.reason, fallback: spec.declared })
    return spec.fallback
  }

  const enabled = new Map<FeatureId, boolean>(FEATURES.map((feature) => [feature.id, read(feature.id)]))
  // An add-on counts as off while the feature it needs is off; that is no option problem.
  for (const feature of FEATURES) {
    if (feature.needs !== null && enabled.get(feature.needs) !== true) enabled.set(feature.id, false)
  }

  const backend = read('judge_backend')
  const origin = read('judge_base_url') ?? JUDGE_ORIGINS[backend]
  const openrouterKey = read('openrouter_key')
  const judgeKeys: { readonly [B in JudgeBackend]: Secret | null } = { typesafe: read('typesafe_key'), openrouter: openrouterKey }
  const judge: Judge = { backend, model: read('judge_model'), origin, key: judgeKeys[backend], keyVariable: read('judge_key_variable') }
  const routes: Routes = {
    minimax: { model: read('routes_minimax_model'), key: read('minimax_key') },
    moonshot: { model: read('routes_moonshot_model'), key: read('moonshot_key') },
    zai: { model: read('routes_zai_model'), key: read('zai_key') },
    deepseek: { model: read('routes_deepseek_model'), key: read('deepseek_key') },
    openrouter: { model: read('routes_openrouter_model'), key: openrouterKey },
  }
  const ruleDirs = read('rules_dirs')

  const settings: Settings = {
    stop_gate: { judge },
    edit_scorecard: { judge, cadence: read('edit_scorecard_cadence') },
    plan_scorecard: { judge },
    priority_review: {
      minPriority: read('priority_review_min_priority'),
      maxReviewers: read('priority_review_max_reviewers'),
      reviewerModel: read('priority_review_reviewer_model'),
    },
    stream_rules: {
      interruptMode: read('stream_rules_interrupt_mode'),
      repeatMode: read('stream_rules_repeat_mode'),
      repeatGap: read('stream_rules_repeat_gap'),
      ruleDirs,
    },
    judged_rules: { judge, threshold: read('judged_rules_threshold'), ruleDirs },
    omfg: { ruleDir: read('omfg_rule_dir') },
    model_tuning: { weight: read('model_tuning_weight') },
    decision_memory: {
      extractModel: read('decision_memory_extract_model'),
      minPromptLength: read('decision_memory_min_prompt_length'),
      consolidateMinutes: read('decision_memory_consolidate_minutes'),
      injectionTokenLimit: read('decision_memory_injection_token_limit'),
    },
    turn_watchdog: {
      interval: read('turn_watchdog_interval'),
      model: read('turn_watchdog_model'),
      minSeverity: read('turn_watchdog_min_severity'),
      maxNotes: read('turn_watchdog_max_notes'),
      immuneTurns: read('turn_watchdog_immune_turns'),
    },
    subagent_routing: {
      explore: read('subagent_routing_explore_route'),
      plan: read('subagent_routing_plan_route'),
      general: read('subagent_routing_general_route'),
      extra: read('subagent_routing_extra_routes'),
      routes,
    },
    ask_model: { defaultRoute: read('ask_model_default_route'), routes },
    loop_guard: { limit: read('loop_guard_limit') },
    diagrams: {
      engine: read('diagrams_default_engine'),
      d2Layout: read('diagrams_d2_layout'),
      d2Theme: read('diagrams_d2_theme'),
      mermaidPolicy: read('diagrams_mermaid_policy'),
      mermaidExemptPaths: read('diagrams_mermaid_exempt_paths'),
    },
    // The width check lays D2 out as Diagrams draws it.
    diagram_check: { checkWrittenFiles: read('diagram_check_written_files'), d2Layout: read('diagrams_d2_layout') },
    privacy: { analyticsOff: read('privacy_analytics_off'), errorReportingOff: read('privacy_error_reporting_off') },
    secret_masking: {
      extraPatterns: read('secret_masking_extra_patterns'),
      minLength: read('secret_masking_min_length'),
      showLabels: read('secret_masking_show_labels'),
    },
  }

  const pick = <K extends FeatureId>(id: K): FeatureConfig<K> =>
    enabled.get(id) === true ? { enabled: true, ...settings[id] } : OFF

  const config: ModpackConfig = {
    stop_gate: pick('stop_gate'),
    edit_scorecard: pick('edit_scorecard'),
    plan_scorecard: pick('plan_scorecard'),
    priority_review: pick('priority_review'),
    stream_rules: pick('stream_rules'),
    judged_rules: pick('judged_rules'),
    omfg: pick('omfg'),
    model_tuning: pick('model_tuning'),
    decision_memory: pick('decision_memory'),
    turn_watchdog: pick('turn_watchdog'),
    subagent_routing: pick('subagent_routing'),
    ask_model: pick('ask_model'),
    loop_guard: pick('loop_guard'),
    diagrams: pick('diagrams'),
    diagram_check: pick('diagram_check'),
    privacy: pick('privacy'),
    secret_masking: pick('secret_masking'),
  }
  return { config, approvedKeyVariables: read('key_variables'), issues }
}

/**
 * Why config.set should refuse `value` for the bare field `key`, or undefined
 * to let it through: the issue parse raises for that key, or an add-on
 * switched on while the feature it needs is off.
 */
export function refusal(options: Readonly<Record<string, unknown>>, key: string, value: unknown): string | undefined {
  const { config, issues } = parse({ ...options, [key]: value })
  const issue = issues.find((item) => item.key === key)
  if (issue !== undefined) return issue.message
  const needs = FEATURES.find((feature) => feature.id === key)?.needs ?? null
  if (needs === null || value !== true || config[needs].enabled) return undefined
  return `needs ${FEATURES.find((feature) => feature.id === needs)?.label ?? needs} on`
}
