import type { Register } from 'claude-code'
import { parse } from './core/config'
import { gui } from './core/gui'
import { install, ownKeys, type FeatureContext, type FeatureModules } from './core/install'
import { Outbound } from './core/outbound'
import { Receipts } from './core/receipts'
import { installDiagramCheck } from './features/diagram-check'
import { installDiagrams } from './features/diagrams'
import { installLoopGuard } from './features/loop-guard'
import { installModelTuning } from './features/model-tuning'
import { installSecretMasking } from './features/secret-masking'

export const register: Register = (on, options) => {
  const parsed = parse(options)
  const receipts = new Receipts()
  const ctx: FeatureContext = { outbound: new Outbound(options), ownKeys: ownKeys(options) }
  // Each built feature, wired as { tools, install: (settings, fellBack, ctx) => { installX(on, settings, fellBack, ctx) } }.
  const modules: FeatureModules = {
    model_tuning: { tools: [], install: (settings, fellBack, ctx) => { installModelTuning(on, settings, fellBack, ctx) } },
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
