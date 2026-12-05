import type { PromptComposeSection } from 'claude-code'
import { expect, test, type Engine } from 'claude-code/testing'
import { CHAR_BUDGET, resolveModelAxis, selectRules, tuningText, type Family, type Tier, type Weight } from '../hooks/features/model-tuning.lib'

type Golden = readonly [id: string, family: Family, version: number | null, tier: Tier, weight: Weight, length: number, rules: readonly string[]]

// What the source (omp-plugin-dynamic-system-prompt 0.6.0 on pi-catalog 17.2.10) gives for each id,
// recorded by running it. The Claude Code ids come first: those are what prompt.compose carries here.
const GOLDEN: readonly Golden[] = [
  ['claude-opus-4-5-20251101', 'anthropic', 4.5, 'flagship', 'medium', 286, ['scope-literalism', 'compaction-persistence']],
  ['claude-sonnet-4-5-20250929', 'anthropic', 4.5, 'mid', 'medium', 286, ['scope-literalism', 'compaction-persistence']],
  ['claude-haiku-4-5-20251001', 'anthropic', 4.5, 'small', 'heavy', 286, ['scope-literalism', 'compaction-persistence']],
  ['claude-opus-4-6[1m]', 'anthropic', 4.6, 'flagship', 'medium', 286, ['scope-literalism', 'compaction-persistence']],
  ['claude-opus-5-5', 'anthropic', 5.5, 'flagship', 'light', 337, ['declared-stop', 'recommendation-not-survey']],
  ['claude-sonnet-5-5', 'anthropic', 5.5, 'mid', 'light', 337, ['declared-stop', 'recommendation-not-survey']],
  ['claude-haiku-5-5', 'anthropic', 5.5, 'small', 'medium', 469, ['declared-stop', 'recommendation-not-survey', 'compaction-persistence']],
  ['claude-fable-5', 'anthropic', 5, 'flagship', 'light', 498, ['declared-stop', 'verify-once', 'recommendation-not-survey']],
  ['claude-opus-4-7', 'anthropic', 4.7, 'flagship', 'medium', 463, ['scope-literalism', 'compaction-persistence', 'house-style-counter']],
  ['claude-3-5-haiku-20241022', 'anthropic', 3.5, 'small', 'heavy', 286, ['scope-literalism', 'compaction-persistence']],
  ['us.anthropic.claude-opus-4-5-20251101-v1:0', 'anthropic', 4.5, 'flagship', 'medium', 286, ['scope-literalism', 'compaction-persistence']],
  ['claude-opus-6', 'anthropic', 6, 'flagship', 'light', 0, []],
  ['gpt-5.6', 'openai', 5.6, 'flagship', 'light', 336, ['declared-stop', 'verify-once']],
  ['gpt-5.2-codex', 'openai', 5.2, 'flagship', 'medium', 174, ['search-stop']],
  ['Kimi-K3', 'kimi', 3, 'flagship', 'light', 692, ['declared-stop', 'reasoning-aim', 'reflect-then-ask', 'recommendation-not-survey']],
  ['deepseek/deepseek-v4-flash:thinking', 'deepseek', 4, 'small', 'medium', 786, ['settled-reading', 'no-filler-verification', 'injected-directive-authority', 'todo-live', 'scope-literalism']],
  ['glm-4.5-air', 'glm', 4.5, 'mid', 'heavy', 298, ['settled-reading', 'no-filler-verification']],
  ['grok-4.6', 'grok', 4.6, 'flagship', 'light', 682, ['declared-stop', 'real-surface-verify', 'settled-reading', 'reflect-then-ask']],
  ['gemini-3.1-flash-lite', 'gemini', 3.1, 'small', 'heavy', 206, ['reflect-then-ask']],
  ['minimax/m2.7', 'minimax', 2.7, 'flagship', 'medium', 179, ['reasoning-aim']],
  ['qwen3.7-max', 'qwen', 3.7, 'flagship', 'light', 179, ['reasoning-aim']],
  ['mistral-large-latest', 'unknown', null, 'flagship', 'heavy', 0, []],
  // The routes catalog's models, recorded the same way on 2026-12-05. The source tunes neither
  // MiniMax-M4 (its MiniMax predicates take the M2 and M3 series only) nor deepseek-flash
  // (its DeepSeek branch needs a v or r version in the id), so routing adds no text for them.
  ['MiniMax-M4', 'unknown', null, 'flagship', 'heavy', 0, []],
  ['MiniMax-M3.1-Flash', 'minimax', 3.1, 'small', 'medium', 155, ['settled-reading']],
  ['MiniMax-M3', 'minimax', 3, 'flagship', 'light', 179, ['reasoning-aim']],
  ['kimi-k3.1-pro', 'kimi', 3.1, 'flagship', 'light', 692, ['declared-stop', 'reasoning-aim', 'reflect-then-ask', 'recommendation-not-survey']],
  [
    'kimi-k3.1-pro-highspeed',
    'kimi',
    3.1,
    'small',
    'medium',
    941,
    ['declared-stop', 'settled-reading', 'no-filler-verification', 'reflect-then-ask', 'confirmation-executed', 'recommendation-not-survey'],
  ],
  ['kimi-k3', 'kimi', 3, 'flagship', 'light', 692, ['declared-stop', 'reasoning-aim', 'reflect-then-ask', 'recommendation-not-survey']],
  ['glm-5.4', 'glm', 5.4, 'flagship', 'light', 318, ['reasoning-aim', 'scope-literalism']],
  ['glm-5.3', 'glm', 5.3, 'flagship', 'light', 318, ['reasoning-aim', 'scope-literalism']],
  ['deepseek-v4-pro', 'deepseek', 4, 'flagship', 'light', 341, ['reasoning-aim', 'recommendation-not-survey']],
  ['deepseek-flash', 'unknown', null, 'flagship', 'heavy', 0, []],
  ['openai/gpt-5.6-terra', 'openai', 5.6, 'flagship', 'light', 336, ['declared-stop', 'verify-once']],
]

test('tier, weight and rules match the source for each id', () => {
  for (const [id, family, version, tier, weight, length, rules] of GOLDEN) {
    const axis = resolveModelAxis(id)
    expect([id, axis]).toEqual([id, { family, version, tier, weight }])
    expect([id, selectRules(axis).map((rule) => rule.id)]).toEqual([id, rules])
    expect([id, tuningText(id, 'auto')?.length ?? 0]).toEqual([id, length])
  }
})

test('the budget trims from the lowest priority: grok-4.6 keeps four rules at light and five at heavy', () => {
  const axis = resolveModelAxis('grok-4.6')
  const light = selectRules(axis).map((rule) => rule.id)
  const heavy = selectRules({ ...axis, weight: 'heavy' }).map((rule) => rule.id)
  expect(axis.weight).toBe('light')
  expect(heavy.slice(0, light.length)).toEqual(light)
  expect(heavy.length).toBe(light.length + 1)
  expect((tuningText('grok-4.6', 'heavy') ?? '').length).toBeGreaterThan(CHAR_BUDGET.light)
  expect((tuningText('grok-4.6', 'auto') ?? '').length).toBeLessThanOrEqual(CHAR_BUDGET.light)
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

const PARTS: readonly (readonly string[])[] = [
  ['', 'openai/', 'anthropic/', 'us.anthropic.', 'openrouter/', 'moonshotai/', 'x-ai/'],
  ['gpt-', 'claude-opus-', 'claude-sonnet-', 'claude-haiku-', 'claude-fable-', 'kimi-k', 'deepseek-v', 'glm-', 'grok-', 'gemini-', 'qwen', 'minimax-m'],
  ['2', '3', '4', '5', '6', '2.7', '3.5', '4-5', '4.6', '4.7', '4-8', '5.2', '5-5', '5.6', '10'],
  ['', '-pro', '-flash', '-flash-lite', '-mini', '-nano', '-air', '-turbo', '-codex', '-plus', '-max', '-haiku', 'v'],
  ['', '-20251101', ':thinking', '-high', '[1m]', '@default', '-preview', '-v1:0'],
]
const WEIGHTS: readonly (Weight | 'auto')[] = ['auto', 'light', 'medium', 'heavy']

test('property: every block fits its budget, holds one rule per concern and never names the model', () => {
  const seed = 0x7e57ab1e
  const rand = generator(seed)
  for (let index = 0; index < 2000; index += 1) {
    const id = PARTS.map((options) => options[Math.floor(rand() * options.length)] ?? '').join('')
    for (const weight of WEIGHTS) {
      const where = 'seed ' + seed + ' case ' + index + ' ' + id + ' ' + weight
      const axis = resolveModelAxis(id)
      const resolved = weight === 'auto' ? axis : { ...axis, weight }
      const rules = selectRules(resolved)
      const text = tuningText(id, weight)
      expect([where, new Set(rules.map((rule) => rule.concern)).size]).toEqual([where, rules.length])
      if (text === null) {
        expect([where, rules.length]).toEqual([where, 0])
        continue
      }
      expect([where, text.length <= CHAR_BUDGET[resolved.weight], text.startsWith('## Model tuning\n\n')]).toEqual([where, true, true])
      expect([where, text.toLowerCase().includes(id.toLowerCase())]).toEqual([where, false])
    }
  }
})

const BASE: readonly PromptComposeSection[] = [{ id: 'intro', text: 'The base prompt.', scope: 'shared' }]
const compose = ($: Engine, model: string) => $.prompt.compose({ model, promptModel: model, surfaces: [], tools: [], outputStyle: null, traits: [] })

test('on: the section rides last as session text, and each model gets the same bytes every time', { options: { model_tuning: true } }, async ($, on) => {
  on('prompt.compose', () => ({ sections: BASE }))
  const opus = 'claude-opus-4-5-20251101'
  const first = await compose($, opus)
  expect(first.sections.slice(0, -1)).toEqual(BASE)
  expect(first.sections.at(-1)).toEqual({ id: 'cc-modpack:model-tuning', text: tuningText(opus, 'auto'), scope: 'session' })
  const haiku = (await compose($, 'claude-haiku-5-5')).sections.at(-1)?.text
  expect(haiku).toBe(tuningText('claude-haiku-5-5', 'auto'))
  expect(haiku).not.toBe(first.sections.at(-1)?.text)
  for (let turn = 0; turn < 3; turn += 1) expect((await compose($, opus)).sections.at(-1)?.text).toBe(first.sections.at(-1)?.text)
  expect((await compose($, 'mistral-large-latest')).sections).toEqual(BASE)
})

test('the weight setting overrides the weight the model resolves to', { options: { model_tuning: true, model_tuning_weight: 'heavy' } }, async ($, on) => {
  on('prompt.compose', () => ({ sections: BASE }))
  const text = (await compose($, 'claude-opus-5-5')).sections.at(-1)?.text
  expect(text).toBe(tuningText('claude-opus-5-5', 'heavy'))
  expect(text).not.toBe(tuningText('claude-opus-5-5', 'auto'))
})

test('off: no section is added', async ($, on) => {
  on('prompt.compose', () => ({ sections: BASE }))
  expect((await compose($, 'claude-opus-4-5-20251101')).sections).toEqual(BASE)
})
