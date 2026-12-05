import type { FeatureConfig, ModpackConfig, Settings } from './config'
import { FEATURES, type FeatureId } from './features'
import type { Outbound } from './outbound'
import type { Receipts } from './receipts'

/** A switched-on feature's settings, as its module receives them. */
export type Enabled<K extends FeatureId> = { readonly enabled: true } & Settings[K]

/**
 * One feature, as register.ts wires it:
 * `{ tools, install: (settings, fellBack, outbound) => { installX(on, settings, fellBack, outbound) } }`,
 * leaving out the arguments installX does not take.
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
   *
   * `outbound` is this load's one gate for text that leaves the machine.
   * Pass each such text through `outbound.redact` when it is sent, never at
   * install: Secret masking installs last and hands the gate its masker then.
   */
  readonly install: (settings: Enabled<K>, fellBack: (note: string) => void, outbound: Outbound) => void
}

export type FeatureModules = { readonly [K in FeatureId]?: FeatureModule<K> }

/**
 * Installs the switched-on features in the order of FEATURES. Each runs in
 * its own try, so a throw stops only that feature and leaves a receipt. A
 * switched-on feature with no module is receipted as not built yet.
 */
export function install(config: ModpackConfig, modules: FeatureModules, receipts: Receipts, outbound: Outbound): void {
  for (const { id } of FEATURES) installOne(id, config, modules, receipts, outbound)
}

/**
 * The tools of every built feature that is not running now: switched off, or
 * failed at install or at session start. The core reads it each time the
 * engine asks for the tool list, so a start that fails hides its tools too.
 */
export function hiddenTools(config: ModpackConfig, modules: FeatureModules, receipts: Receipts): ReadonlySet<string> {
  const hidden = new Set<string>()
  for (const { id } of FEATURES) {
    const isRunning = config[id].enabled && receipts.standing(id).kind === 'running'
    if (!isRunning) for (const tool of modules[id]?.tools ?? []) hidden.add(tool)
  }
  return hidden
}

function installOne<K extends FeatureId>(id: K, config: ModpackConfig, modules: FeatureModules, receipts: Receipts, outbound: Outbound): void {
  const feature: FeatureConfig<K> = config[id]
  const module: FeatureModule<K> | undefined = modules[id]
  if (!feature.enabled) return
  if (module === undefined) {
    receipts.notBuilt(id)
    return
  }
  try {
    module.install(feature, (note) => receipts.fellBack(id, note), outbound)
  } catch (error) {
    receipts.failed(id, error)
  }
}
