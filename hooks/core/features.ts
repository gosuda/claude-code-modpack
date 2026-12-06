// The one table of features. plugin.json declares the secrets first, since
// /plugin configure lists fields in manifest order and keys are what it is for
// (docs/spikes.md S4d); they are never /config rows. Then, in this order, each
// switch, its own settings, and the settings of each group it is the first to use.
//
// Features install in this order, and the first hook registered runs outermost
// (docs/spikes.md S10). Secret masking is the last row, so its unmask runs
// innermost and no other feature sees a real secret value. A test holds that.

/** plugin.json's name. Rows are keyed "<plugin>.<field>" and tools "mcp__<plugin>__<name>"; scripts/drift.ts checks it. */
export const PLUGIN = 'cc-modpack'

/** plugin.json's version, sent in the user-agent of every request to a provider and to the judge; scripts/drift.ts checks it. */
export const VERSION = '0.3.0'

export const GROUPS = {
  judge: {
    settings: ['judge_backend', 'judge_model', 'judge_base_url', 'judge_key_variable'],
    secrets: ['typesafe_key', 'openrouter_key'],
  },
  keys: {
    settings: ['key_variables'],
    secrets: [],
  },
  rules: {
    settings: ['rules_dirs'],
    secrets: [],
  },
  routes: {
    settings: ['routes_minimax_model', 'routes_moonshot_model', 'routes_zai_model', 'routes_deepseek_model', 'routes_openrouter_model'],
    secrets: ['minimax_key', 'moonshot_key', 'zai_key', 'deepseek_key', 'openrouter_key'],
  },
} as const

// `needs` names the feature an add-on belongs to. The add-on counts as off,
// and its /config row hides, while that feature is off.
export const FEATURES = [
  {
    id: 'stop_gate',
    label: 'Stop gate',
    settings: [],
    groups: ['judge', 'keys'],
    needs: null,
  },
  {
    id: 'edit_scorecard',
    label: 'Edit scorecard',
    settings: ['edit_scorecard_cadence'],
    groups: ['judge', 'keys'],
    needs: null,
  },
  {
    id: 'plan_scorecard',
    label: 'Plan scorecard',
    settings: [],
    groups: ['judge', 'keys'],
    needs: null,
  },
  {
    id: 'priority_review',
    label: 'Priority review',
    settings: ['priority_review_min_priority', 'priority_review_max_reviewers', 'priority_review_reviewer_model'],
    groups: [],
    needs: null,
  },
  {
    id: 'stream_rules',
    label: 'Stream rules',
    settings: ['stream_rules_interrupt_mode', 'stream_rules_repeat_mode', 'stream_rules_repeat_gap'],
    groups: ['rules'],
    needs: null,
  },
  {
    id: 'judged_rules',
    label: 'Judged rules',
    settings: ['judged_rules_threshold'],
    groups: ['judge', 'keys', 'rules'],
    needs: null,
  },
  {
    id: 'omfg',
    label: '/omfg',
    settings: ['omfg_rule_dir'],
    groups: [],
    needs: null,
  },
  {
    id: 'model_tuning',
    label: 'Model tuning',
    settings: ['model_tuning_weight'],
    groups: [],
    needs: null,
  },
  {
    id: 'decision_memory',
    label: 'Decision memory',
    settings: [
      'decision_memory_extract_model',
      'decision_memory_min_prompt_length',
      'decision_memory_consolidate_minutes',
      'decision_memory_injection_token_limit',
    ],
    groups: [],
    needs: null,
  },
  {
    id: 'turn_watchdog',
    label: 'Turn watchdog',
    settings: [
      'turn_watchdog_interval',
      'turn_watchdog_model',
      'turn_watchdog_min_severity',
      'turn_watchdog_max_notes',
      'turn_watchdog_immune_turns',
    ],
    groups: [],
    needs: null,
  },
  {
    id: 'subagent_routing',
    label: 'Subagent routing',
    settings: [
      'subagent_routing_explore_route',
      'subagent_routing_plan_route',
      'subagent_routing_general_route',
      'subagent_routing_extra_routes',
    ],
    groups: ['routes', 'keys'],
    needs: null,
  },
  {
    id: 'ask_model',
    label: 'Ask model',
    settings: ['ask_model_default_route'],
    groups: ['routes', 'keys'],
    needs: null,
  },
  {
    id: 'loop_guard',
    label: 'Loop guard',
    settings: ['loop_guard_limit'],
    groups: [],
    needs: null,
  },
  {
    id: 'diagrams',
    label: 'Diagrams',
    settings: [
      'diagrams_default_engine',
      'diagrams_d2_layout',
      'diagrams_d2_theme',
      'diagrams_mermaid_policy',
      'diagrams_mermaid_exempt_paths',
    ],
    groups: [],
    needs: null,
  },
  {
    id: 'diagram_check',
    label: 'Diagram check',
    settings: ['diagram_check_written_files'],
    groups: [],
    needs: 'diagrams',
  },
  {
    id: 'privacy',
    label: 'Privacy',
    settings: ['privacy_analytics_off', 'privacy_error_reporting_off'],
    groups: [],
    needs: null,
  },
  {
    id: 'secret_masking',
    label: 'Secret masking',
    settings: ['secret_masking_extra_patterns', 'secret_masking_min_length', 'secret_masking_show_labels'],
    groups: [],
    needs: null,
  },
] as const

export type Feature = (typeof FEATURES)[number]
export type FeatureId = Feature['id']
export type GroupId = keyof typeof GROUPS
export type SettingKey = Feature['settings'][number] | (typeof GROUPS)[GroupId]['settings'][number]
export type SecretKey = (typeof GROUPS)[GroupId]['secrets'][number]
export type OptionKey = FeatureId | SettingKey | SecretKey

/** The key fields, each once, in manifest order. */
export const SECRET_KEYS: readonly SecretKey[] = [...new Set(Object.values(GROUPS).flatMap((group) => group.secrets))]
