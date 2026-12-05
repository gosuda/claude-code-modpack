import type { EngineInterface } from 'claude-code'
import type { FeatureConfig, ModpackConfig } from './config'
import type { FeatureId } from './features'
import type { Enabled } from './install'
import { oneLine, type Receipts } from './receipts'
import { startAskModel } from '../features/ask-model'
import { startDecisionMemory } from '../features/decision-memory'
import { startDiagramCheck } from '../features/diagram-check'
import { startOmfg } from '../features/omfg'
import { startPriorityReview } from '../features/priority-review'
import { startPrivacy } from '../features/privacy'
import { startSecretMasking, stopSecretMasking } from '../features/secret-masking'
import { startSubagentRouting } from '../features/subagent-routing'
import { startTurnWatchdog } from '../features/turn-watchdog'

/**
 * Runs the session-start work of each running feature: registering a tool, a
 * command or an agent type. The core's one session.start hook calls this
 * after its own work. validate passes `$` only to functions named at a
 * file's top level or imported, so each feature's start<Feature> is imported
 * here and called by name, one line per feature in feature-table order:
 *
 *   startOne(config, receipts, 'ask_model', (settings, fellBack) => startAskModel($, settings, fellBack)),
 *
 * A switched-off feature can have a line too, to take back what an earlier
 * load left in the process, such as Secret masking's variables.
 *
 * The starts run together, and session.start has a 10 s budget
 * (docs/spikes.md S4): start work registers and returns. It compiles,
 * renders and fetches nothing.
 */
export async function startFeatures($: EngineInterface, config: ModpackConfig, receipts: Receipts): Promise<void> {
  await Promise.all([
    // Each feature with start work adds its line here.
    startOne(config, receipts, 'priority_review', (settings) => startPriorityReview($, settings, config.secret_masking.enabled)),
    startOne(config, receipts, 'omfg', () => startOmfg($)),
    startOne(config, receipts, 'decision_memory', (settings, fellBack, note) => startDecisionMemory($, settings, fellBack, note)),
    startOne(config, receipts, 'turn_watchdog', (settings, fellBack) => startTurnWatchdog($, settings, fellBack)),
    startOne(config, receipts, 'subagent_routing', (settings, fellBack, note) => startSubagentRouting($, settings, fellBack, note)),
    startOne(config, receipts, 'ask_model', (settings, fellBack) => startAskModel($, settings, fellBack)),
    startOne(config, receipts, 'diagram_check', (settings, fellBack) => startDiagramCheck($, fellBack)),
    startOne(config, receipts, 'privacy', (settings, fellBack, note) => startPrivacy($, settings, fellBack, note)),
    startOne(config, receipts, 'secret_masking', () => startSecretMasking($)),
    // Switched off, Secret masking takes the values an earlier load set out of the environment, which a reload keeps.
    config.secret_masking.enabled ? Promise.resolve() : stopSecretMasking($),
  ])
}

/**
 * One feature's start, in its own try. It runs only while the feature is on
 * and installed; a throw marks the feature failed, which also hides its tools.
 * `fellBack` leaves a receipt and `note` sets the feature's /modpack line
 * (Receipts). It never rejects.
 */
export async function startOne<K extends FeatureId>(
  config: ModpackConfig,
  receipts: Receipts,
  id: K,
  start: (settings: Enabled<K>, fellBack: (reason: string) => void, note: (text: string) => void) => Promise<void>,
): Promise<void> {
  const feature: FeatureConfig<K> = config[id]
  if (!feature.enabled || receipts.standing(id).kind !== 'running') return
  try {
    await start(
      feature,
      (reason) => receipts.fellBack(id, reason),
      (text) => receipts.note(id, text),
    )
  } catch (error) {
    receipts.failed(id, 'at session start: ' + oneLine(error))
  }
}
