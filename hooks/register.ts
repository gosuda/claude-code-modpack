import type { Register } from 'claude-code'
import { parse } from './core/config'
import { gui } from './core/gui'
import { install, type FeatureModules } from './core/install'
import { Outbound } from './core/outbound'
import { Receipts } from './core/receipts'
import { installLoopGuard } from './features/loop-guard'
import { installModelTuning } from './features/model-tuning'
import { installSecretMasking } from './features/secret-masking'

export const register: Register = (on, options) => {
  const parsed = parse(options)
  const receipts = new Receipts()
  const outbound = new Outbound(options)
  // Each built feature, wired as { tools, install: (settings, fellBack, outbound) => { installX(on, settings, fellBack, outbound) } }.
  const modules: FeatureModules = {
    model_tuning: { tools: [], install: (settings) => { installModelTuning(on, settings) } },
    loop_guard: { tools: [], install: (settings, fellBack) => { installLoopGuard(on, settings, fellBack) } },
    // Privacy's work is all at session start (core/start.ts).
    privacy: { tools: [], install: () => {} },
    secret_masking: { tools: [], install: (settings, fellBack, outbound) => { installSecretMasking(on, settings, fellBack, outbound, options) } },
  }
  install(parsed.config, modules, receipts, outbound)
  gui(on, options, parsed, modules, receipts)
}
