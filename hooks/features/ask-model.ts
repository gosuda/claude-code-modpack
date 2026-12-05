import type { EngineInterface, On } from 'claude-code'
import { PLUGIN } from '../core/features'
import type { Enabled, FeatureContext } from '../core/install'
import { oneLine } from '../core/receipts'
import { NAME, readInput, reply, toolSpec } from './ask-model.lib'

// The name the model calls it by (ToolSpec `name`); core's tool.list hook hides it by the same spelling.
const TOOL = `mcp__${PLUGIN}__${NAME}`

/**
 * Serves ask_model: one question to the route the call names, else the
 * default route, through ctx.routes. The answer names the model and its token
 * counts. A failure is the call's error, with its cause, and nothing goes to
 * Claude in its place. Router.complete passes the question through the
 * outbound gate as it sends it.
 *
 * The hook matches the tool by name, so under Code Mode it serves a script's
 * calls too (docs/spikes.md S1). It is the tool's body, so no hook budget
 * bounds it (HookBudget); the request's own timeout does.
 */
export function installAskModel(on: On, settings: Enabled<'ask_model'>, fellBack: (note: string) => void, ctx: FeatureContext): void {
  const { routes } = ctx
  if (routes === undefined) throw new Error('the install context has no provider routes')

  on('tool.run', { tool: TOOL }, async ($, e) => {
    const input = readInput(e)
    if (input.kind === 'refused') return { deny: input.reason }
    const provider = input.route ?? settings.defaultRoute
    return reply(provider, await routes.complete((url, init) => $.http.fetch(url, init), provider, { prompt: input.prompt }))
  }).catch(($, e, next) => {
    fellBack('ask_model failed: ' + oneLine(next.error.message ?? next.error.kind))
    return { deny: 'ask_model could not run. /modpack shows why.' }
  })
}

/** Registers ask_model, read-only, with each route's model in its description. */
export async function startAskModel($: EngineInterface, settings: Enabled<'ask_model'>, fellBack: (note: string) => void): Promise<void> {
  const { tool } = await $.tool.register(toolSpec(settings))
  if (tool !== TOOL) fellBack(`the tool registered as ${tool}, not ${TOOL}, so no hook serves it and /config cannot hide it`)
}
