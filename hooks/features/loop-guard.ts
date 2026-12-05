import type { On } from 'claude-code'
import type { Enabled, FeatureContext } from '../core/install'
import { callKey, LoopGuard, refusal } from './loop-guard.lib'

/**
 * Refuses a tool call that its agent already ran `limit` times in a row.
 *
 * The tool.call hook has no matcher, so under Code Mode it hears each call a
 * script makes under that tool's name, and a refusal reaches the model as the
 * script's thrown error (docs/spikes.md S1). Agents are told apart by
 * `agentId`, which is absent on the main loop. A plugin's own call on $
 * (/omfg's confirm dialog, say) is not the model's, so it neither counts nor
 * is refused.
 */
export function installLoopGuard(on: On, settings: Enabled<'loop_guard'>, fellBack: (note: string) => void, ctx: FeatureContext): void {
  const guard = new LoopGuard(settings.limit)

  on('tool.call', async ($, e, next) => {
    if (next.origin.pluginId !== undefined) return next(e)
    const key = callKey(e.tool, e)
    if (!guard.admit(e.agentId, key)) return { deny: refusal(e.tool, settings.limit) }
    const result = await next(e)
    if (result.deny === undefined && result.isError !== true) guard.succeeded(e.agentId, key)
    return result
  }).catch(($, e, next) => {
    // A guard failure never blocks: the call runs, or keeps the result it had.
    fellBack('a check failed, so a call ran unguarded')
    return next(e)
  })

  // A prompt brings new direction, so every streak starts again.
  on('prompt.submit', ($, e, next) => {
    guard.reset()
    return next(e)
  }).catch(($, e, next) => next(e))
}
