import type { EngineInterface, On } from 'claude-code'
import { review } from '../core/judge'
import type { Enabled, FeatureContext } from '../core/install'
import { oneLine } from '../core/receipts'
import { configFolder, holdMs } from './edit-scorecard.lib'
import { scoreOne } from './edit-scorecard'
import { isPlanFile, planSource, PLANS_DIR } from './plan-scorecard.lib'

type Plan = { readonly kind: 'plan'; readonly text: string; readonly path: string } | { readonly kind: 'none'; readonly reason: string }

/**
 * Reviews the plan ExitPlanMode returns, through the judge's plan route,
 * after the call ran: the plan exists only once it is approved, so the card
 * is advice for the next step. A FAIL or WARN card reaches the model as
 * the call's context; every outcome shows the person a notice row.
 *
 * The plan is the result's `plan` text, else the file its `filePath` names
 * when that is a .md file in the plans folder of Claude Code's own folder
 * (CLAUDE_CONFIG_DIR, else ~/.claude), where Claude Code keeps plans. The
 * hook matches the tool by
 * name, so it hears a script's call too (docs/spikes.md S1). It passes the
 * call on as it came, holds it at most HOLD_MS for the review (scoreOne),
 * and never blocks on the judge's failure.
 */
export function installPlanScorecard(on: On, settings: Enabled<'plan_scorecard'>, fellBack: (note: string) => void, ctx: FeatureContext): void {
  const { judge } = ctx
  if (judge === undefined) throw new Error('no judge was set up for this load')

  on('tool.call', { tool: 'ExitPlanMode' }, async ($, e, next) => {
    const result = await next(e)
    if (result.deny !== undefined || result.isError === true) return result
    const plan = await planOf($, result.result)
    if (plan.kind === 'none') {
      fellBack('a plan went unreviewed: ' + plan.reason)
      return result
    }
    const pending = review($, judge, { route: 'plan', text: plan.text })
    const label = { feature: 'Plan scorecard', target: plan.path, when: { kind: 'in-time' } } as const
    // The person approved the plan before it could be read, so even an ERROR only advises.
    const scored = await scoreOne($, pending, { ms: holdMs(next.budget.remainingMs), signal: next.signal }, label, e.agentId, fellBack, false)
    return scored === null ? result : { ...result, context: [...(result.context ?? []), scored.card] }
  }).catch(($, e, next) => {
    // Advice never blocks: the call keeps its result.
    fellBack('a plan went unreviewed: ' + oneLine(next.error.message ?? next.error.kind))
    return next(e)
  })
}

/** The plan's text and where it was, reading a file only inside the plans folder. */
async function planOf($: EngineInterface, result: unknown): Promise<Plan> {
  const source = planSource(result)
  switch (source.kind) {
    case 'text':
      return { kind: 'plan', text: source.text, path: source.path }
    case 'none':
      return source
    case 'file': {
      const [configDir, home] = await Promise.all([$.env.get('CLAUDE_CONFIG_DIR'), $.env.get('HOME')])
      const folder = configFolder(configDir, home)
      if (folder === null) return { kind: 'none', reason: "Claude Code's folder is unknown (CLAUDE_CONFIG_DIR is not an absolute path, or HOME is not set), so its plans folder is too" }
      const where = folder + '/' + PLANS_DIR
      const [plans, file] = await Promise.all([realPath($, where), realPath($, source.path)])
      if (plans === null || file === null || !isPlanFile(file, plans)) return { kind: 'none', reason: 'its file is not a .md file in ' + where }
      const text = await $.fs.read(file).catch(() => null)
      if (text === null || text.trim() === '') return { kind: 'none', reason: 'its file could not be read, or is empty' }
      return { kind: 'plan', text, path: file }
    }
    default: {
      const unknown: never = source
      return unknown
    }
  }
}

/** Where the path lands, every link followed; null when it leads nowhere or the look is refused. */
async function realPath($: EngineInterface, path: string): Promise<string | null> {
  const stat = await $.fs.stat(path, { resolve: true }).catch(() => null)
  return stat?.realPath ?? null
}
