import type { EngineInterface } from 'claude-code'
import type { FeatureConfig, ModpackConfig } from './config'
import type { FeatureId } from './features'
import type { Enabled } from './install'
import { oneLine, type Receipts } from './receipts'
import { startPrivacy } from '../features/privacy'
import { startSecretMasking } from '../features/secret-masking'

/**
 * Runs the session-start work of each running feature: registering a tool, a
 * command or an agent type. The core's one session.start hook calls this
 * after its own work. validate passes `$` only to functions named at a
 * file's top level or imported, so each feature's start<Feature> is imported
 * here and called by name, one line per feature in feature-table order:
 *
 *   startOne(config, receipts, 'ask_model', (settings, fellBack) => startAskModel($, settings, fellBack)),
 *
 * The starts run together, and session.start has a 10 s budget
 * (docs/spikes.md S4): start work registers and returns. It compiles,
 * renders and fetches nothing.
 */
export async function startFeatures($: EngineInterface, config: ModpackConfig, receipts: Receipts): Promise<void> {
  await Promise.all([
    // Each feature with start work adds its line here.
    startOne(config, receipts, 'privacy', (settings, fellBack) => startPrivacy($, settings, fellBack)),
    startOne(config, receipts, 'secret_masking', () => startSecretMasking($)),
  ])
}

/**
 * One feature's start, in its own try. It runs only while the feature is on
 * and installed; a throw marks the feature failed. It never rejects.
 */
export async function startOne<K extends FeatureId>(
  config: ModpackConfig,
  receipts: Receipts,
  id: K,
  start: (settings: Enabled<K>, fellBack: (note: string) => void) => Promise<void>,
): Promise<void> {
  const feature: FeatureConfig<K> = config[id]
  if (!feature.enabled || receipts.standing(id).kind !== 'running') return
  try {
    await start(feature, (note) => receipts.fellBack(id, note))
  } catch (error) {
    receipts.failed(id, 'at session start: ' + oneLine(error))
  }
}
