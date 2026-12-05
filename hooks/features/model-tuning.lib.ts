// Ported from omp-plugin-dynamic-system-prompt 0.6.0 (src/model-axis.ts, src/rules.ts,
// src/render.ts; MIT, Copyright (c) 2026 metaphorics). The model-id parsers that
// source imports are ported from @oh-my-pi/pi-catalog 17.2.10, the version its
// lockfile pins (src/identity/classify.ts and family.ts; MIT, Copyright (c) 2025
// Mario Zechner, 2025-2026 Can Bölük). NOTICE carries both notices. The status line,
// the profile label and the settings reader are left out.

export type Family = 'openai' | 'anthropic' | 'gemini' | 'glm' | 'kimi' | 'deepseek' | 'grok' | 'qwen' | 'minimax' | 'unknown'
export type Tier = 'flagship' | 'mid' | 'small'
export type Weight = 'light' | 'medium' | 'heavy'

export type ModelAxis = {
  readonly family: Family
  /** The series version: gpt-5.6 is 5.6, kimi-k2.7 is 2.7, opus-4-8 is 4.8; null when it does not parse. */
  readonly version: number | null
  readonly tier: Tier
  readonly weight: Weight
}

type SemVer = { readonly major: number; readonly minor: number }

// pi-catalog 17.2.10 reads a version off a fixed table: one major digit and a minor of 0 to 10.
function parseSemVer(text: string): SemVer | null {
  const match = /^(\d)(?:[.-](\d|10))?$/.exec(text)
  if (match === null || match[1] === undefined) return null
  return { major: Number(match[1]), minor: Number(match[2] ?? 0) }
}

function semVerToNumber({ major, minor }: SemVer): number {
  return minor === 0 ? major : major + minor / 10 ** String(minor).length
}

function versionOf(text: string | undefined): number | null {
  const version = text === undefined ? null : parseSemVer(text)
  return version === null ? null : semVerToNumber(version)
}

function bareModelId(modelId: string): string {
  return modelId.slice(modelId.lastIndexOf('/') + 1)
}

function normalizeModelId(modelId: string): string {
  let id = bareModelId(modelId).toLowerCase().trim()
  let previous: string
  do {
    previous = id
    id = id
      .replace(/:(thinking|free|batch|discounted)$/, '')
      .replace(/-(free|cheaper)$/, '')
      .replace(/@default$/, '')
      .replace(/\[1m\]$/, '')
      .replace(/-(high|low|medium|minimal|xhigh)$/, '')
  } while (id !== previous)
  return id
}

// The structured parsers of pi-catalog's identity/classify.ts. Each returns the series version and the kind token.
type Parsed = { readonly version: number; readonly kind: string }

function parsed(version: number | null, kind: string | undefined): Parsed | null {
  return version === null || kind === undefined ? null : { version, kind }
}

function parseOpenAIModel(id: string): Parsed | null {
  const match = /gpt-(\d+(?:\.\d+){0,2})(?:-(codex-spark|codex-mini|codex-max|codex|mini|max|nano))?\b/.exec(id)
  return match === null ? null : parsed(versionOf(match[1]), match[2] ?? 'base')
}

function parseAnthropicModel(id: string): Parsed | null {
  const kindFirst = /claude-(opus|sonnet|fable|mythos)-(\d{1,2}(?:[.-]\d{1,2}){0,2})\b/.exec(id)
  if (kindFirst !== null) return parsed(versionOf(kindFirst[2]), kindFirst[1])
  const versionFirst = /claude-(\d{1,2}(?:[.-]\d{1,2}){0,2})-(opus|sonnet|fable|mythos)\b/.exec(id)
  return versionFirst === null ? null : parsed(versionOf(versionFirst[1]), versionFirst[2])
}

function parseGeminiModel(id: string): Parsed | null {
  const match = /gemini-(\d+(?:\.\d+){0,2})-(pro|flash)\b/.exec(id.endsWith('-preview') ? id.slice(0, -'-preview'.length) : id)
  return match === null ? null : parsed(versionOf(match[1]), match[2])
}

function parseGlmModel(id: string): Parsed | null {
  const match = /glm-(\d{1,2}(?:\.\d+)?)(v)?(?:-(air|turbo|flashx|flash|preview))?\b/.exec(id)
  return match === null ? null : parsed(versionOf(match[1]), match[3] ?? 'base')
}

// The family predicates of pi-catalog's identity/family.ts.
const isKimiModelId = (id: string): boolean => id.includes('moonshotai/kimi') || /(^|\/)kimi[-.]/i.test(id)
const isClaudeModelId = (id: string): boolean => /(^|[/.])claude[-.]/i.test(id)
const isQwenModelId = (id: string): boolean => id.toLowerCase().includes('qwen')
const isDeepseekModelId = (id: string): boolean => id.toLowerCase().includes('deepseek')

function isMinimaxModelId(id: string): boolean {
  const lower = id.toLowerCase()
  if (!lower.includes('minimax')) return false
  return /(?:^|[/.-])m2\d*(?:[.-]\d+)?(?:[-.:_]|$)/i.test(lower) || /(?:^|[/._-])(?:minimax[/._-])?m3(?:[-.:_]|$)/i.test(lower)
}

// A catalog predicate may hold on the raw id and not the normalized one, or the other way round.
const matchesFamily = (is: (id: string) => boolean, id: string, normalized: string): boolean => is(id) || is(normalized)

function versionFromDigits(major: string | undefined, minor: string | undefined): number | null {
  if (major === undefined) return null
  return minor === undefined ? Number(major) : Number(major) + Number(minor) / 10 ** minor.length
}

const VERSION_PATTERNS = {
  kimi: /kimi.*?k(\d+)(?:[.\-_](\d+))?/,
  deepseek: /deepseek.*?[vr](\d+)(?:[.\-_](\d+))?/,
  grok: /grok.*?(\d+)(?:[.\-_](\d+))?/,
  qwen: /qwen.*?(\d+)(?:[.\-_](\d+))?/,
  // Loose on purpose: it runs only on ids a MiniMax predicate already matched.
  minimax: /m(\d+)(?:[.\-_](\d+))?/,
} as const

function patternVersion(family: keyof typeof VERSION_PATTERNS, normalized: string): number | null {
  const match = VERSION_PATTERNS[family].exec(normalized)
  return match === null ? null : versionFromDigits(match[1], match[2])
}

// Tier tokens sit between separators in real ids, so "mini" never fires inside "minimax".
const boundary = (tokens: readonly string[]): readonly RegExp[] => tokens.map((token) => new RegExp(`(^|[-._/])${token}($|[-._/])`))
const SMALL_TOKENS = boundary(['flash', 'mini', 'nano', 'lite', 'air', 'turbo', 'highspeed', 'fast', 'spark'])
const MID_TOKENS = boundary(['chat', 'instruct', 'plus', 'next'])

function tierFromTokens(normalized: string): Tier {
  if (SMALL_TOKENS.some((token) => token.test(normalized))) return 'small'
  if (MID_TOKENS.some((token) => token.test(normalized))) return 'mid'
  return 'flagship'
}

// Capability buys silence: a model at its family's frontier gets the lightest prompt.
const FRONTIER_VERSION: { readonly [F in Family]: number } = {
  openai: 5.5,
  anthropic: 5,
  gemini: 3.5,
  glm: 5.2,
  kimi: 3,
  deepseek: 4,
  grok: 4.5,
  qwen: 3.7,
  minimax: 3,
  unknown: Number.POSITIVE_INFINITY,
}

const GENERATION_STEP: { readonly [F in Family]: number } = {
  openai: 0.3,
  anthropic: 0.5,
  gemini: 0.5,
  glm: 0.5,
  kimi: 0.4,
  deepseek: 1,
  grok: 0.5,
  qwen: 0.3,
  minimax: 0.5,
  unknown: 0,
}

const WEIGHTS: readonly [Weight, Weight, Weight] = ['light', 'medium', 'heavy']

function deriveWeight(family: Family, version: number | null, tier: Tier): Weight {
  if (family === 'unknown') return 'heavy'
  let score: 0 | 1 | 2 = 2
  if (version !== null && version >= FRONTIER_VERSION[family]) score = 0
  else if (version !== null && version >= FRONTIER_VERSION[family] - GENERATION_STEP[family]) score = 1
  const penalty = tier === 'small' ? 1 : 0
  return WEIGHTS[Math.min(score + penalty, 2)] ?? 'heavy'
}

const axis = (family: Family, version: number | null, tier: Tier): ModelAxis => ({
  family,
  version,
  tier,
  weight: deriveWeight(family, version, tier),
})

/**
 * Haiku's series version sits before the kind in older ids (claude-3-5-haiku-20241022)
 * and after it in newer ones (claude-haiku-4-5). An 8-digit run is a snapshot date, never a version.
 */
function haikuVersion(normalized: string): number | null {
  const before = /(\d+)(?:[-._](\d+))?[-._]haiku/.exec(normalized)
  if (before !== null) return versionFromDigits(before[1], before[2])
  const after = /haiku[-._]?(\d+)(?:[.\-_](\d+))?/.exec(normalized)
  if (after === null || /^\d{8}$/.test(after[1] ?? '')) return null
  return versionFromDigits(after[1], after[2])
}

/** The family, series version, tier and weight a model id resolves to. */
export function resolveModelAxis(modelId: string): ModelAxis {
  const normalized = normalizeModelId(modelId)

  const openai = parseOpenAIModel(normalized)
  if (openai !== null) {
    const isSmall = ['mini', 'nano', 'codex-mini', 'codex-spark'].includes(openai.kind)
    return axis('openai', openai.version, isSmall ? 'small' : 'flagship')
  }

  const anthropic = parseAnthropicModel(normalized)
  if (anthropic !== null) return axis('anthropic', anthropic.version, anthropic.kind === 'sonnet' ? 'mid' : 'flagship')

  // pi-catalog's Anthropic parser has no haiku kind.
  if (normalized.includes('haiku') && matchesFamily(isClaudeModelId, modelId, normalized)) {
    const version = haikuVersion(normalized)
    if (version !== null) return axis('anthropic', version, 'small')
  }

  const gemini = parseGeminiModel(normalized)
  if (gemini !== null) {
    // flash-lite is the small SKU, so it is checked before flash.
    const tier: Tier = normalized.includes('flash-lite') ? 'small' : gemini.kind === 'pro' ? 'flagship' : 'mid'
    return axis('gemini', gemini.version, tier)
  }

  const glm = parseGlmModel(normalized)
  if (glm !== null) {
    const tier: Tier = glm.kind === 'base' ? 'flagship' : glm.kind === 'air' || glm.kind === 'turbo' ? 'mid' : 'small'
    return axis('glm', glm.version, tier)
  }

  const byPattern = (family: keyof typeof VERSION_PATTERNS, isFamily: boolean): ModelAxis | null => {
    const version = isFamily ? patternVersion(family, normalized) : null
    return version === null ? null : axis(family, version, tierFromTokens(normalized))
  }
  return (
    byPattern('kimi', matchesFamily(isKimiModelId, modelId, normalized)) ??
    byPattern('deepseek', matchesFamily(isDeepseekModelId, modelId, normalized)) ??
    // The catalog has no Grok family predicate, so a grok- prefix decides.
    byPattern('grok', normalized.startsWith('grok-') || normalized.includes('/grok-')) ??
    byPattern('qwen', matchesFamily(isQwenModelId, modelId, normalized)) ??
    byPattern('minimax', matchesFamily(isMinimaxModelId, modelId, normalized)) ??
    axis('unknown', null, 'flagship')
  )
}

type Concern =
  | 'completion'
  | 'verification'
  | 'deliberation'
  | 'harness-contract'
  | 'retrieval'
  | 'ambiguity'
  | 're-litigation'
  | 'todo'
  | 'reporting'
  | 'scope'
  | 'context-budget'
  | 'aesthetics'

export type TuningRule = {
  readonly id: string
  readonly concern: Concern
  readonly minWeight: Weight
  readonly priority: number
  readonly applies: (axis: ModelAxis) => boolean
  readonly directive: string
}

const OPEN_WEIGHT_FAMILIES: readonly Family[] = ['deepseek', 'kimi', 'qwen', 'minimax', 'glm']
const isOpenWeight = (axis: ModelAxis): boolean => OPEN_WEIGHT_FAMILIES.includes(axis.family)

/** A closed series band, so a rule written for one series never drifts onto the next. */
const band = (axis: ModelAxis, family: Family, from: number, below: number): boolean =>
  axis.family === family && axis.version !== null && axis.version >= from && axis.version < below

// Exact versions: the catalog's Grok ids carry version-parse artifacts around these two series.
const isTunedGrok = (axis: ModelAxis): boolean => axis.family === 'grok' && (axis.version === 4.5 || axis.version === 4.6)

// Sparse by evidence, as in the source: a rule is here only where a family's guidance or behaviour shows it needs the correction.
const TUNING_RULES: readonly TuningRule[] = [
  {
    id: 'declared-stop',
    concern: 'completion',
    minWeight: 'light',
    priority: 8,
    applies: (axis) =>
      (axis.family === 'openai' && (axis.version === 5.5 || axis.version === 5.6)) ||
      band(axis, 'anthropic', 5, 6) ||
      band(axis, 'kimi', 3, 4) ||
      isTunedGrok(axis),
    directive:
      'Name the observable end state that ends the turn, then work to it. When it holds, report and stop; further passes over settled work add churn, not confidence.',
  },
  {
    id: 'verify-once',
    concern: 'verification',
    minWeight: 'light',
    priority: 9,
    applies: (axis) =>
      (axis.family === 'openai' && axis.version === 5.6) || (axis.family === 'anthropic' && axis.version === 5 && axis.tier === 'flagship'),
    directive:
      'Run the check the repository requires; when none applies, run the narrowest check that proves the edit. A pass stays settled until new evidence contradicts it.',
  },
  {
    id: 'real-surface-verify',
    concern: 'verification',
    minWeight: 'light',
    priority: 10,
    applies: isTunedGrok,
    directive:
      'Verify through the real surface: run the command or open the app and walk the paths you changed. When output resists reading, capture it, list what is wrong, fix those items.',
  },
  {
    id: 'settled-reading',
    concern: 'deliberation',
    minWeight: 'light',
    priority: 11,
    applies: (axis) => (isOpenWeight(axis) && axis.tier !== 'flagship') || isTunedGrok(axis),
    directive:
      'Settle one reading and act on it; reopen it only when a tool result contradicts it. Re-deliberating the same evidence adds no information.',
  },
  {
    id: 'reasoning-aim',
    concern: 'deliberation',
    minWeight: 'light',
    priority: 12,
    applies: (axis) => isOpenWeight(axis) && axis.tier === 'flagship',
    directive:
      'Aim extended reasoning at the problem and end it in an action. When reasoning stalls on a missing fact, fetch the fact; a cheap read beats a long internal debate.',
  },
  {
    id: 'effort-calibration',
    concern: 'deliberation',
    minWeight: 'medium',
    priority: 13,
    applies: (axis) => axis.family === 'grok',
    directive:
      'Match deliberation to the decision. Route classification, formatting, lookups, and specified edits straight to action; spend depth on ambiguity and irreversible steps.',
  },
  {
    id: 'no-filler-verification',
    concern: 'verification',
    minWeight: 'medium',
    priority: 14,
    applies: (axis) => axis.family === 'kimi' || axis.family === 'deepseek' || axis.family === 'glm',
    directive:
      'When the answer is already in context, return it. Skip filler verification language and do not re-derive facts you settled earlier this turn.',
  },
  {
    id: 'injected-directive-authority',
    concern: 'harness-contract',
    minWeight: 'medium',
    priority: 15,
    applies: (axis) => axis.family === 'deepseek' && axis.version === 4,
    directive:
      "Injected text binds you: skills, rules, mode directives, and hook messages carry the authority of the user's own words. The harness decided by injecting it; execute it as written.",
  },
  {
    id: 'search-stop',
    concern: 'retrieval',
    minWeight: 'medium',
    priority: 16,
    applies: (axis) => axis.family === 'openai' && axis.version !== null && axis.version < 5.5,
    directive:
      'Stop searching when one wave answers the question, a fact appears twice, or two waves add nothing. Search again only for a new unknown, never as reassurance.',
  },
  {
    id: 'reflect-then-ask',
    concern: 'ambiguity',
    minWeight: 'light',
    priority: 20,
    applies: (axis) => band(axis, 'kimi', 3, 4) || (axis.family === 'grok' && axis.version === 4.6) || band(axis, 'gemini', 3, 4),
    directive:
      'Reread the request once for ambiguity; resolve what the code and conversation settle and fill trivial gaps in silence. If a reading still changes the deliverable, ask one question and stop.',
  },
  {
    id: 'confirmation-executed',
    concern: 're-litigation',
    minWeight: 'medium',
    priority: 21,
    applies: (axis) => band(axis, 'kimi', 2.6, 4),
    directive:
      'When the user has already chosen in plain words, acknowledge the choice and execute it. Options the user eliminated stay closed.',
  },
  {
    id: 'todo-live',
    concern: 'todo',
    minWeight: 'medium',
    priority: 22,
    applies: (axis) => axis.family === 'deepseek' && axis.version === 4,
    directive:
      'Write the task list before the first edit and move it as you go: one item in progress, each item closed the moment it finishes. A list that lags the work is a defect.',
  },
  {
    id: 'recommendation-not-survey',
    concern: 'reporting',
    minWeight: 'light',
    priority: 25,
    applies: (axis) =>
      band(axis, 'anthropic', 5, 6) ||
      band(axis, 'kimi', 2.6, 4) ||
      (axis.family === 'deepseek' && axis.version === 4 && axis.tier === 'flagship') ||
      isTunedGrok(axis),
    directive:
      'When you weigh options for the user, give one recommendation and the reason for it. Lead a report with the outcome and its evidence; do not restate the request.',
  },
  {
    id: 'scope-literalism',
    concern: 'scope',
    minWeight: 'light',
    priority: 30,
    // Claude 5 is left out: its failure mode inverted to over-scoping.
    applies: (axis) =>
      (axis.family === 'anthropic' && axis.version !== null && axis.version < 5) ||
      band(axis, 'glm', 5.2, 6) ||
      (axis.family === 'deepseek' && axis.version === 4 && axis.tier === 'small'),
    directive:
      'Read scope literally: every, all, and each mean the full set, and a fix that recurs covers every occurrence. State the scope you applied.',
  },
  {
    id: 'compaction-persistence',
    concern: 'context-budget',
    minWeight: 'medium',
    priority: 40,
    // Unbounded on purpose: it states a fact about the harness, not a model defect.
    applies: (axis) => axis.family === 'anthropic',
    directive:
      'This harness compacts context on its own. Do not wrap up early because the window is filling; keep working until the task is done.',
  },
  {
    id: 'house-style-counter',
    concern: 'aesthetics',
    minWeight: 'medium',
    priority: 50,
    applies: (axis) => axis.family === 'anthropic' && axis.version !== null && axis.version >= 4.7 && axis.version < 5,
    directive:
      'For frontend work with no stated visual direction, derive one from the project or propose distinct options first. Do not fall back to your default cream-and-serif house style.',
  },
]

const HEADER = '## Model tuning'

/** The most characters (UTF-16 code units) a block may hold at each weight, header and blank lines included. */
export const CHAR_BUDGET: { readonly [W in Weight]: number } = { light: 700, medium: 1600, heavy: 3000 }

const WEIGHT_RANK: { readonly [W in Weight]: number } = { light: 0, medium: 1, heavy: 2 }

function formatBlock(rules: readonly TuningRule[]): string {
  return HEADER + '\n\n' + rules.map((rule) => rule.directive).join('\n\n')
}

/**
 * The rules a block carries: those that apply and fit the weight, by priority
 * (then id), one per concern, cut from the end until the block fits the budget.
 */
export function selectRules(axis: ModelAxis): readonly TuningRule[] {
  const candidates = TUNING_RULES.filter((rule) => rule.applies(axis) && WEIGHT_RANK[rule.minWeight] <= WEIGHT_RANK[axis.weight]).sort(
    (a, b) => a.priority - b.priority || a.id.localeCompare(b.id),
  )
  const concerns = new Set<Concern>()
  let kept = candidates.filter((rule) => {
    if (concerns.has(rule.concern)) return false
    concerns.add(rule.concern)
    return true
  })
  while (kept.length > 0 && formatBlock(kept).length > CHAR_BUDGET[axis.weight]) kept = kept.slice(0, -1)
  return kept
}

/**
 * The tuning block for a model id, or null when no rule applies. `weight`
 * overrides the weight the id resolves to, unless it is `auto`. The block
 * never names the model.
 */
export function tuningText(modelId: string, weight: Weight | 'auto'): string | null {
  const resolved = resolveModelAxis(modelId)
  const rules = selectRules(weight === 'auto' ? resolved : { ...resolved, weight })
  return rules.length === 0 ? null : formatBlock(rules)
}
