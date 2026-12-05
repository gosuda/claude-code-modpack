import type { Register } from 'claude-code'
import { parse } from './core/config'
import { gui } from './core/gui'
import { install, ownKeys, type FeatureContext, type FeatureModules } from './core/install'
import { judgeFor } from './core/judge'
import { Outbound } from './core/outbound'
import { Receipts } from './core/receipts'
import { routerFor } from './core/routes'
import { installAskModel } from './features/ask-model'
import { installDiagramCheck } from './features/diagram-check'
import { installDiagrams } from './features/diagrams'
import { installEditScorecard } from './features/edit-scorecard'
import { installLoopGuard } from './features/loop-guard'
import { installModelTuning } from './features/model-tuning'
import { installPlanScorecard } from './features/plan-scorecard'
import { installSecretMasking } from './features/secret-masking'
import { installStopGate } from './features/stop-gate'
import { installSubagentRouting } from './features/subagent-routing'

export const register: Register = (on, options) => {
  const parsed = parse(options)
  const receipts = new Receipts()
  const outbound = new Outbound(options)
  const routes = routerFor(parsed.config, outbound)
  const judge = judgeFor(parsed.config, outbound, receipts)
  const ctx: FeatureContext = {
    outbound,
    ownKeys: ownKeys(options),
    ...(routes === null ? {} : { routes }),
    ...(judge === null ? {} : { judge }),
  }
  // Each built feature, wired as { tools, install: (settings, fellBack, ctx) => { installX(on, settings, fellBack, ctx) } }.
  const modules: FeatureModules = {
    stop_gate: { tools: [], install: (settings, fellBack, ctx) => { installStopGate(on, settings, fellBack, ctx) } },
    edit_scorecard: { tools: [], install: (settings, fellBack, ctx) => { installEditScorecard(on, settings, fellBack, ctx) } },
    plan_scorecard: { tools: [], install: (settings, fellBack, ctx) => { installPlanScorecard(on, settings, fellBack, ctx) } },
    model_tuning: { tools: [], install: (settings, fellBack, ctx) => { installModelTuning(on, settings, fellBack, ctx) } },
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
  gui(on, options, parsed, modules, receipts)
}
