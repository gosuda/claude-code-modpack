import { expect, test } from 'claude-code/testing'
import { RE2JS } from '../hooks/vendor/re2js/index.js'
import { FEATURES, GROUPS, type FeatureId } from '../hooks/core/features'
import { parse, refusal, type ModpackConfig } from '../hooks/core/config'

const MARKER = 'sk-modpack-marker-7f3a'
const SECRET_KEYS: readonly string[] = [...new Set(Object.values(GROUPS).flatMap((group) => group.secrets))]
const OPTION_KEYS: readonly string[] = [
  ...FEATURES.flatMap((feature) => [feature.id, ...feature.settings]),
  ...Object.values(GROUPS).flatMap((group) => group.settings),
  ...SECRET_KEYS,
]

const isOff = (config: ModpackConfig, id: FeatureId): boolean =>
  !config[id].enabled && Object.keys(config[id]).length === 1

const printable = (config: ModpackConfig): string =>
  JSON.stringify(config, (_key, value: unknown) => (value instanceof RE2JS ? value.pattern() : value))

test('no options: every feature is off and nothing is reported', () => {
  const { config, issues } = parse({})
  expect(issues).toEqual([])
  for (const feature of FEATURES) expect(isOff(config, feature.id)).toBe(true)
})

test('a switched-on feature gets its default settings', () => {
  const { config, issues } = parse({ stream_rules: true, judged_rules: true })
  expect(issues).toEqual([])
  expect(config.stream_rules).toEqual({
    enabled: true,
    interruptMode: 'tool-only',
    repeatMode: 'once',
    repeatGap: 10,
    ruleDirs: [
      { root: 'project', path: '.agents/rules' },
      { root: 'home', path: '.agents/rules' },
    ],
  })
  expect(config.judged_rules).toMatchObject({
    enabled: true,
    threshold: 0.7,
    judge: { backend: 'typesafe', model: 'jev-1.14.0', origin: 'https://api.typesafe.ai', key: null },
  })
})

test('a bad value falls back to its default and names its field', () => {
  const { config, issues } = parse({ loop_guard: true, loop_guard_limit: 0, stop_gate: 'yes' })
  expect(config.loop_guard).toEqual({ enabled: true, limit: 4 })
  expect(isOff(config, 'stop_gate')).toBe(true)
  expect(issues).toEqual([
    { key: 'stop_gate', message: 'must be on or off', fallback: false },
    { key: 'loop_guard_limit', message: 'must be a whole number from 1 to 100', fallback: 4 },
  ])
})

test('text rows parse into typed values', () => {
  const { config, issues } = parse({
    subagent_routing: true,
    subagent_routing_extra_routes: ' reviewer=deepseek, my-plugin:auditor = minimax ,',
    secret_masking: true,
    secret_masking_extra_patterns: 'AKIA[0-9A-Z]{16}   ghp_[A-Za-z0-9]{36}',
    diagrams: true,
    diagrams_mermaid_exempt_paths: '~/repos/elegant-mermaid, /srv/a/./b/../c',
    omfg: true,
    omfg_rule_dir: './rules/',
  })
  expect(issues).toEqual([])
  expect(config.subagent_routing).toMatchObject({
    extra: [
      { agentType: 'reviewer', route: 'deepseek' },
      { agentType: 'my-plugin:auditor', route: 'minimax' },
    ],
  })
  expect(config.secret_masking.enabled && config.secret_masking.extraPatterns.map((p) => p.pattern())).toEqual([
    'AKIA[0-9A-Z]{16}',
    'ghp_[A-Za-z0-9]{36}',
  ])
  expect(config.diagrams).toMatchObject({
    mermaidExemptPaths: [
      { root: 'home', path: 'repos/elegant-mermaid' },
      { root: 'absolute', path: 'srv/a/c' },
    ],
  })
  expect(config.omfg).toEqual({ enabled: true, ruleDir: { root: 'project', path: 'rules' } })
})

test('text rows refuse what they cannot use, with the reason', () => {
  const cases: readonly (readonly [string, unknown, string])[] = [
    ['subagent_routing_extra_routes', 'reviewer', 'entry "reviewer" must read type=route'],
    ['subagent_routing_extra_routes', 'Explore=zai', 'Explore has its own row'],
    ['subagent_routing_extra_routes', 'a=gpt', '"gpt" is not a route; use one of: claude, minimax, moonshot, zai, deepseek, openrouter'],
    ['subagent_routing_extra_routes', 'a=zai, a=minimax', 'a is listed twice'],
    ['subagent_routing_extra_routes', 'a b=zai', '"a b" is not an agent type name'],
    ['secret_masking_extra_patterns', 'ok (', 'pattern 2 is not a valid RE2 pattern'],
    ['secret_masking_extra_patterns', 'x*', 'pattern 1 matches empty text'],
    ['rules_dirs', '.agents/rules, ../elsewhere', 'entry "../elsewhere" climbs above its root'],
    ['rules_dirs', '~/../etc', 'entry "~/../etc" climbs above its root'],
    ['rules_dirs', '~bob/rules', 'entry "~bob/rules" names another user; only ~/ is supported'],
    ['rules_dirs', 'C:\\rules', 'entry "C:\\\\rules" must be a POSIX path'],
    ['diagrams_mermaid_exempt_paths', 'elegant-mermaid', 'entry "elegant-mermaid" must start with / or ~/'],
    ['omfg_rule_dir', '  ', 'is empty'],
    ['judge_model', 'jev 1', 'must be a model id: up to 128 letters, digits and . _ : / @ + -'],
    ['routes_zai_model', 'glm 4', 'must be a model id: up to 128 letters, digits and . _ : / @ + -'],
    ['judged_rules_threshold', 0, 'must be a number above 0 and at most 1'],
    ['edit_scorecard_cadence', 'hourly', 'must be one of: each-edit, turn-end'],
  ]
  for (const [key, value, message] of cases) expect([key, refusal({}, key, value)]).toEqual([key, message])
})

test('refusal lets good values and foreign keys through', () => {
  expect(refusal({}, 'loop_guard_limit', 5)).toBeUndefined()
  expect(refusal({}, 'routes_zai_model', '')).toBeUndefined()
  expect(refusal({}, 'not_a_modpack_key', 'anything')).toBeUndefined()
})

test('Diagram check is an add-on: off with no option problem while Diagrams is off, and refused on then', () => {
  const { config, issues } = parse({ diagram_check: true })
  expect(isOff(config, 'diagram_check')).toBe(true)
  expect(issues).toEqual([])
  expect(parse({ diagrams: true, diagram_check: true }).config.diagram_check).toEqual({ enabled: true, checkWrittenFiles: false, d2Layout: 'dagre' })
  expect(parse({ diagrams: true, diagrams_d2_layout: 'elk', diagram_check: true }).config.diagram_check).toEqual({ enabled: true, checkWrittenFiles: false, d2Layout: 'elk' })
  expect(refusal({}, 'diagram_check', true)).toBe('needs Diagrams on')
  expect(refusal({ diagrams: false }, 'diagram_check', true)).toBe('needs Diagrams on')
  expect(refusal({ diagrams: true }, 'diagram_check', true)).toBeUndefined()
  expect(refusal({ diagram_check: true }, 'diagram_check', false)).toBeUndefined()
  expect(refusal({ diagrams: true, diagram_check: true }, 'diagrams', false)).toBeUndefined()
})

test('an extra route may not name a type that has its own row, or list a type twice, in any case', () => {
  const cases: readonly (readonly [string, string])[] = [
    ['explore=zai', 'Explore has its own row'],
    ['PLAN=minimax', 'Plan has its own row'],
    ['General-Purpose=deepseek', 'general-purpose has its own row'],
    ['reviewer=zai, Reviewer=minimax', 'Reviewer is listed twice'],
  ]
  for (const [value, message] of cases) expect([value, refusal({}, 'subagent_routing_extra_routes', value)]).toEqual([value, message])
})

test('a pattern that can match empty text at any position is refused', () => {
  const empty = ['\\b', '\\b(?:foo)?', '\\B', '^', '$', '(?m)^', 'a*', 'a|', '(?i)z|', '(?:)', '^$', '[\\s\\S]*']
  for (const pattern of empty) {
    expect([pattern, refusal({}, 'secret_masking_extra_patterns', 'AKIA[0-9A-Z]{16} ' + pattern)]).toEqual([pattern, 'pattern 2 matches empty text'])
  }
  expect(refusal({}, 'secret_masking_extra_patterns', '\\bghp_[A-Za-z0-9]{36}\\b token=[a-z]+$')).toBeUndefined()
})

test('the judge base URL must spell https:// itself', () => {
  for (const url of ['https:evil.example', 'HTTPS:evil.example', 'https:/evil.example', 'https:\\\\evil.example', 'https:\\/evil.example']) {
    expect([url, refusal({}, 'judge_base_url', url)]).toEqual([url, 'must start with https://'])
  }
  expect(refusal({}, 'judge_base_url', 'HTTPS://Judge.Example')).toBeUndefined()
})

test('the judge base URL takes any bare https origin for either backend, and never echoes a refused URL', () => {
  const origin = (options: Readonly<Record<string, unknown>>): unknown => {
    const { config } = parse({ stop_gate: true, ...options })
    return config.stop_gate.enabled ? config.stop_gate.judge.origin : 'off'
  }
  expect(origin({})).toBe('https://api.typesafe.ai')
  expect(origin({ judge_backend: 'openrouter' })).toBe('https://openrouter.ai')
  expect(origin({ judge_base_url: ' HTTPS://Judge.Example.COM./ ' })).toBe('https://judge.example.com')
  expect(origin({ judge_base_url: 'https://judge.example.com:443' })).toBe('https://judge.example.com')
  expect(origin({ judge_backend: 'openrouter', judge_base_url: 'https://gateway.example' })).toBe('https://gateway.example')
  expect(origin({ judge_backend: 'typesafe', judge_base_url: 'https://openrouter.ai' })).toBe('https://openrouter.ai')
  expect(refusal({}, 'judge_base_url', 'https://judge.example')).toBeUndefined()
  const secret = 'Zx9-secret-in-url'
  const refused = [
    'https://' + secret + '@judge.example',
    'https://judge.example:' + secret,
    'https://judge.example/' + secret,
    'https://judge.example/?' + secret,
    'https://judge.example/#' + secret,
    'https://judge.example\\@' + secret,
    'https://judge.example:8443',
    'https://\u{ff41}' + secret + '.example',
    'http://judge.example',
    'https://./',
    'https://judge..example',
    secret,
  ]
  for (const url of refused) {
    const reason = refusal({}, 'judge_base_url', url)
    expect([url, typeof reason]).toEqual([url, 'string'])
    expect([url, String(reason).includes(secret) || String(reason).includes('judge')]).toEqual([url, false])
    expect([url, origin({ judge_base_url: url })]).toEqual([url, 'https://api.typesafe.ai'])
  }
})

test('keys reach the features that use them and never print', () => {
  const { config, issues } = parse({
    stop_gate: true,
    judge_backend: 'openrouter',
    ask_model: true,
    typesafe_key: MARKER + '-ts',
    openrouter_key: ' ' + MARKER + '-or\n',
    minimax_key: MARKER + ' has spaces',
  })
  expect(config.stop_gate.enabled && config.stop_gate.judge.key?.reveal()).toBe(MARKER + '-or')
  expect(config.ask_model.enabled && config.ask_model.routes.openrouter.key?.reveal()).toBe(MARKER + '-or')
  expect(config.ask_model.enabled && config.ask_model.routes.minimax.key).toBeNull()
  expect(issues).toEqual([{ key: 'minimax_key', message: 'is not a usable key: use printable ASCII with no spaces', fallback: '' }])
  expect(printable(config).includes(MARKER)).toBe(false)
  expect(String(config.stop_gate.enabled && config.stop_gate.judge.key)).toBe('[secret]')
})

function generator(seed: number): () => number {
  let state = seed >>> 0
  return () => {
    state = (state + 0x6d2b79f5) >>> 0
    let t = state
    t = Math.imul(t ^ (t >>> 15), t | 1)
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61)
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296
  }
}

const FRAGMENTS = [
  '', ' ', ',', '=', '~', '~/', '/', '..', '.agents/rules', 'C:\\x', '\t', 'true', 'claude', 'minimax', 'zai', 'Explore',
  'reviewer=deepseek', 'a=b', 'P3', 'tool-only', 'each-edit', 'jev-1.14.0', 'https://api.typesafe.ai', 'https://openrouter.ai',
  'http://', '@', '?', '#', '(', ')', '*', '[0-9]{4}', 'AKIA', '\\s', 'é', '\u{ff41}', '\u{0}',
] as const

function randomText(rand: () => number): string {
  let text = ''
  const parts = Math.floor(rand() * 5)
  for (let i = 0; i < parts; i += 1) text += FRAGMENTS[Math.floor(rand() * FRAGMENTS.length)] ?? ''
  return text
}

function randomValue(rand: () => number, key: string): unknown {
  if (SECRET_KEYS.includes(key) && rand() < 0.5) {
    return [MARKER, MARKER + ' spaced', ' ' + MARKER + '\n', ''][Math.floor(rand() * 4)]
  }
  const kind = Math.floor(rand() * 9)
  switch (kind) {
    case 0:
      return rand() < 0.5
    case 1:
      return Math.floor(rand() * 2100) - 50
    case 2:
      return rand() * 2 - 0.5
    case 3:
      return [Number.NaN, Number.POSITIVE_INFINITY, -0, 1e9][Math.floor(rand() * 4)]
    case 4:
    case 5:
      return randomText(rand)
    case 6:
      return [randomText(rand), randomText(rand)]
    case 7:
      return null
    default:
      return true
  }
}

test('property: random options never throw and never yield a setting for an off feature', { timeoutMs: 60_000 }, () => {
  const seed = 0x5eed2026
  const rand = generator(seed)
  const failures: string[] = []
  for (let index = 0; index < 400 && failures.length < 20; index += 1) {
    const options: Record<string, unknown> = {}
    for (const key of [...OPTION_KEYS, 'unknown_key']) {
      if (rand() < 0.6) options[key] = randomValue(rand, key)
    }
    const where = 'seed ' + seed + ' case ' + index
    try {
      const { config, issues } = parse(options)
      for (const feature of FEATURES) {
        const isOn = options[feature.id] === true && (feature.needs === null || options[feature.needs] === true)
        if (config[feature.id].enabled !== isOn) failures.push(where + ': ' + feature.id + ' enabled is ' + String(!isOn))
        if (!isOn && !isOff(config, feature.id)) failures.push(where + ': ' + feature.id + ' is off but carries settings')
      }
      for (const issue of issues) {
        if (options[issue.key] === undefined) failures.push(where + ': issue for unset ' + issue.key)
        if (issue.message.includes(MARKER)) failures.push(where + ': issue for ' + issue.key + ' quotes a key')
      }
      if (printable(config).includes(MARKER)) failures.push(where + ': config prints a key')
    } catch (error) {
      failures.push(where + ': threw ' + String(error))
    }
  }
  expect(failures).toEqual([])
})
