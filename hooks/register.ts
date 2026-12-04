import type { Register } from 'claude-code'
import { parse } from './core/config'
import { gui } from './core/gui'
import { install, type FeatureModules } from './core/install'
import { Receipts } from './core/receipts'

export const register: Register = (on, options) => {
  const parsed = parse(options)
  const receipts = new Receipts()
  // Each built feature, wired as { tools, install: (settings, fellBack) => { installX(on, settings, fellBack) } }.
  // None is built yet, so a switched-on feature reports "not built yet".
  const modules: FeatureModules = {}
  const hiddenTools = install(parsed.config, modules, receipts)
  gui(on, options, parsed, hiddenTools, receipts)
}
