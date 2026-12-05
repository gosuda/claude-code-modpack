import type { FeatureId } from '../../hooks/core/features'
import type { FeatureModule, FeatureModules } from '../../hooks/core/install'

/**
 * A module for every feature, with no tools, that calls `each` with its id
 * at install, so a test spreads it and names only the modules it drives.
 */
export function modulesOf(each: (id: FeatureId) => void = () => {}): FeatureModules {
  const module = <K extends FeatureId>(id: K): FeatureModule<K> => ({ tools: [], install: () => each(id) })
  return {
    stop_gate: module('stop_gate'),
    edit_scorecard: module('edit_scorecard'),
    plan_scorecard: module('plan_scorecard'),
    priority_review: module('priority_review'),
    stream_rules: module('stream_rules'),
    judged_rules: module('judged_rules'),
    omfg: module('omfg'),
    model_tuning: module('model_tuning'),
    decision_memory: module('decision_memory'),
    turn_watchdog: module('turn_watchdog'),
    subagent_routing: module('subagent_routing'),
    ask_model: module('ask_model'),
    loop_guard: module('loop_guard'),
    diagrams: module('diagrams'),
    diagram_check: module('diagram_check'),
    privacy: module('privacy'),
    secret_masking: module('secret_masking'),
  }
}
