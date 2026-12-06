import type { Register } from 'claude-code'
import { parse } from './core/config'
import { gui } from './core/gui'
import { install, ownKeys, type FeatureContext, type FeatureModules } from './core/install'
import { judgeFor, judgeSettings } from './core/judge'
import { KeyVariable } from './core/key-variable'
import { Outbound } from './core/outbound'
import { Receipts } from './core/receipts'
import { routerFor } from './core/routes'
import { rulesFor, watchRules } from './core/rules'
import { installAskModel } from './features/ask-model'
import { installDecisionMemory } from './features/decision-memory'
import { installDiagramCheck } from './features/diagram-check'
import { installDiagrams } from './features/diagrams'
import { installEditScorecard } from './features/edit-scorecard'
import { installJudgedRules } from './features/judged-rules'
import { installLoopGuard } from './features/loop-guard'
import { installModelTuning } from './features/model-tuning'
import { installOmfg } from './features/omfg'
import { installPlanScorecard } from './features/plan-scorecard'
import { installPriorityReview } from './features/priority-review'
import { installSecretMasking } from './features/secret-masking'
import { installStopGate } from './features/stop-gate'
import { installStreamRules } from './features/stream-rules'
import { installSubagentRouting } from './features/subagent-routing'
import { installTurnWatchdog } from './features/turn-watchdog'

export const register: Register = (on, options) => {
  const parsed = parse(options)
  const receipts = new Receipts()
  const keyVariable = new KeyVariable(judgeSettings(parsed.config)?.keyVariable ?? null)
  const outbound = new Outbound(options, keyVariable)
  const routes = routerFor(parsed.config, outbound)
  const judge = judgeFor(parsed.config, keyVariable, outbound, receipts)
  const rules = rulesFor(parsed.config, receipts)
  const ctx: FeatureContext = {
    outbound,
    ownKeys: ownKeys(options),
    keyVariable,
    ...(routes === null ? {} : { routes }),
    ...(judge === null ? {} : { judge }),
    ...(rules === null ? {} : { rules }),
  }
  // The rule files stay current while a feature that reads them is on.
  if (rules !== null) watchRules(on, rules)
  // Each feature, wired as { tools, install: (settings, fellBack, ctx) => { installX(on, settings, fellBack, ctx) } }.
  const modules: FeatureModules = {
    stop_gate: { tools: [], install: (settings, fellBack, ctx) => { installStopGate(on, settings, fellBack, ctx) } },
    edit_scorecard: { tools: [], install: (settings, fellBack, ctx) => { installEditScorecard(on, settings, fellBack, ctx) } },
    plan_scorecard: { tools: [], install: (settings, fellBack, ctx) => { installPlanScorecard(on, settings, fellBack, ctx) } },
    priority_review: { tools: ['review_submit'], install: (settings, fellBack, ctx) => { installPriorityReview(on, settings, fellBack, ctx) } },
    stream_rules: { tools: [], install: (settings, fellBack, ctx) => { installStreamRules(on, settings, fellBack, ctx) } },
    judged_rules: { tools: [], install: (settings, fellBack, ctx) => { installJudgedRules(on, settings, fellBack, ctx) } },
    omfg: {
      tools: [],
      install: (settings, fellBack, ctx) => {
        installOmfg(on, settings, fellBack, ctx, { stream: parsed.config.stream_rules.enabled, judged: parsed.config.judged_rules.enabled })
      },
    },
    model_tuning: { tools: [], install: (settings, fellBack, ctx) => { installModelTuning(on, settings, fellBack, ctx) } },
    decision_memory: { tools: [], install: (settings, fellBack, ctx) => { installDecisionMemory(on, settings, fellBack, ctx) } },
    turn_watchdog: { tools: [], install: (settings, fellBack, ctx) => { installTurnWatchdog(on, settings, fellBack, ctx) } },
    subagent_routing: { tools: [], install: (settings, fellBack, ctx) => { installSubagentRouting(on, settings, fellBack, ctx) } },
    ask_model: { tools: ['ask_model'], install: (settings, fellBack, ctx) => { installAskModel(on, settings, fellBack, ctx) } },
    loop_guard: { tools: [], install: (settings, fellBack, ctx) => { installLoopGuard(on, settings, fellBack, ctx) } },
    diagrams: { tools: [], install: (settings, fellBack, ctx) => { installDiagrams(on, settings, fellBack, ctx, parsed.config.diagram_check.enabled) } },
    diagram_check: { tools: ['check_diagram'], install: (settings, fellBack, ctx) => { installDiagramCheck(on, settings, fellBack, ctx) } },
    // Privacy's work is all at session start (core/start.ts).
    privacy: { tools: [], install: () => {} },
    secret_masking: { tools: [], install: (settings, fellBack, ctx) => { installSecretMasking(on, settings, fellBack, ctx) } },
  }
  install(parsed.config, modules, receipts, ctx)
  gui(on, options, parsed, modules, receipts, ctx)
}
