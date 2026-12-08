import * as v from '../vendor/valibot/index.mjs'
import type { FeatureConfig, ModpackConfig, Settings } from './config'
import { FEATURES, SECRET_KEYS, type FeatureId } from './features'
import type { ModelCalls } from './calls'
import type { Outbound } from './outbound'
import type { JudgeClient } from './judge'
import type { EnvKeys } from './key-variable'
import type { Receipts } from './receipts'
import type { Router } from './routes'
import type { RuleBook } from './rules'

/** A switched-on feature's settings, as its module receives them. */
export type Enabled<K extends FeatureId> = { readonly enabled: true } & Settings[K]

/** One of the pack's key fields that holds a value: the field's name in capitals, and the value, trimmed. */
export type OwnKey = { readonly label: string; readonly value: string }

/**
 * What every feature's install gets beside its settings: one per load, made
 * in register.ts. A field only some features need is optional, set only while
 * one of them is on; such a feature checks it before its first `on` call.
 * A new field is one line here and one in register.ts.
 */
export type FeatureContext = {
  /**
   * This load's one gate for text that leaves the machine. Pass each such
   * text through `outbound.redact` when it is sent, never at install: Secret
   * masking installs last and hands the gate its masker then.
   */
  readonly outbound: Outbound
  /** The pack's own keys, longest first (ownKeys). Secret masking masks them by value. */
  readonly ownKeys: readonly OwnKey[]
  /**
   * The environment variables the keys may come from: each key field's own
   * and the judge key variable. Inside a hook, readEnvKeys($, ctx.env) reads
   * them once per load; Secret masking masks their keys by value too.
   */
  readonly env: EnvKeys
  /** The provider routes (core/routes.ts), set only while Ask model or Subagent routing is on. */
  readonly routes?: Router
  /**
   * The judge (core/judge.ts), set only while Stop gate, Edit scorecard, Plan
   * scorecard or Judged rules is on. Inside a hook, call review($, ctx.judge, subject)
   * or ask($, ctx.judge, state, questions) from core/judge.ts: validate refuses `$`
   * passed to a method. Neither throws; show a skip as notice(reason). Subject,
   * Questions and notice are in core/judge.lib.ts.
   */
  readonly judge?: JudgeClient
  /**
   * The rule files (core/rules.ts), set only while Stream rules, Judged rules
   * or /omfg is on. Inside a hook, call loadRules($, ctx.rules): it never
   * throws, reads the folders at session start and again after a watched rule
   * file changes, and lists each file that did not load in /modpack. Rule, applies, parseRule and
   * serializeRule are in core/rules.lib.ts; ruleFolder says where a rule-dir
   * setting points. After writing a rule file, call ctx.rules.forget().
   */
  readonly rules?: RuleBook
  /**
   * This load's model calls (core/calls.ts), set only while Decision memory or
   * /omfg is on. Call callModel($, ctx.calls, request) in place of
   * $.model.complete: it runs the call as a background agent while
   * CLAUDE_CODE_ATTRIBUTION_HEADER is off, and never rejects.
   */
  readonly calls?: ModelCalls
}

const OwnKeyValue = v.pipe(v.string(), v.trim(), v.nonEmpty())

/**
 * The pack's key fields that hold a value, longest first, so a key that holds
 * another is found whole. Read from the raw options as the outbound gate
 * reads them: a value parse refused still counts.
 */
export function ownKeys(options: Readonly<Record<string, unknown>>): readonly OwnKey[] {
  const keys: OwnKey[] = []
  for (const key of SECRET_KEYS) {
    const parsed = v.safeParse(OwnKeyValue, options[key])
    if (parsed.success) keys.push({ label: key.toUpperCase(), value: parsed.output })
  }
  return keys.sort((a, b) => b.value.length - a.value.length)
}

/**
 * One feature, as register.ts wires it:
 * `{ tools, install: (settings, fellBack, ctx) => { installX(on, settings, fellBack, ctx) } }`.
 * claude plugin validate takes `on` and `$` only as arguments to a function
 * named at the top of a file, and refuses any use of such a call's value. So
 * `installX` gets `on` there and returns nothing, and session-start work
 * is a named function that core/start.ts calls.
 */
export type FeatureModule<K extends FeatureId> = {
  /** The names the feature passes to $.tool.register, so the core can hide them while it is not running (hiddenTools). */
  readonly tools: readonly string[]
  /**
   * Registers the feature's hooks. Do every step that can throw before the
   * first `on` call: a throw stops the feature, but a hook registered before
   * it stays live. `fellBack` leaves a receipt that /modpack shows.
   */
  readonly install: (settings: Enabled<K>, fellBack: (note: string) => void, ctx: FeatureContext) => void
}

/** Every feature's module: a feature with no module does not compile. */
export type FeatureModules = { readonly [K in FeatureId]: FeatureModule<K> }

/**
 * Installs the switched-on features in the order of FEATURES. Each runs in
 * its own try, so a throw stops only that feature and leaves a receipt.
 */
export function install(config: ModpackConfig, modules: FeatureModules, receipts: Receipts, ctx: FeatureContext): void {
  for (const { id } of FEATURES) installOne(id, config, modules, receipts, ctx)
}

/**
 * The tools of every feature that is not running now: switched off, or
 * failed at install or at session start. The core reads it each time the
 * engine asks for the tool list, so a start that fails hides its tools too.
 */
export function hiddenTools(config: ModpackConfig, modules: FeatureModules, receipts: Receipts): ReadonlySet<string> {
  const hidden = new Set<string>()
  for (const { id } of FEATURES) {
    const isRunning = config[id].enabled && receipts.standing(id).kind === 'running'
    if (!isRunning) for (const tool of modules[id].tools) hidden.add(tool)
  }
  return hidden
}

function installOne<K extends FeatureId>(id: K, config: ModpackConfig, modules: FeatureModules, receipts: Receipts, ctx: FeatureContext): void {
  const feature: FeatureConfig<K> = config[id]
  const module: FeatureModule<K> = modules[id]
  if (!feature.enabled) return
  try {
    module.install(feature, (note) => receipts.fellBack(id, note), ctx)
  } catch (error) {
    receipts.failed(id, error)
  }
}
