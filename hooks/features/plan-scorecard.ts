import type { EngineInterface, On } from 'claude-code'
import { review } from '../core/judge'
import type { Enabled, FeatureContext } from '../core/install'
import { oneLine } from '../core/receipts'
import { holdMs } from './edit-scorecard.lib'
import { scoreOne } from './edit-scorecard'
import { isPlanFile, planSource, PLANS_DIR } from './plan-scorecard.lib'

type Plan = { readonly kind: 'plan'; readonly text: string; readonly path: string } | { readonly kind: 'none'; readonly reason: string }

/**
 * Reviews the plan ExitPlanMode returns, through the judge's plan route,
 * after the call ran: the plan exists only once it is approved, so the card
 * is advice for the next step. A FAIL or UNCERTAIN card reaches the model as
 * the call's context; every outcome shows the person a notice row.
 *
 * The plan is the result's `plan` text, else the file its `filePath` names
 * when that is a .md file in ~/.claude/plans. The hook matches the tool by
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
    const shown = await scoreOne($, pending, { ms: holdMs(next.budget.remainingMs), signal: next.signal }, label, e.agentId, fellBack)
    return shown === null ? result : { ...result, context: [...(result.context ?? []), shown] }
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
      const home = await $.env.get('HOME')
      if (home === undefined || home === '') return { kind: 'none', reason: 'HOME is not set, so the plans folder is unknown' }
      const [plans, file] = await Promise.all([realPath($, home + '/' + PLANS_DIR), realPath($, source.path)])
      if (plans === null || file === null || !isPlanFile(file, plans)) return { kind: 'none', reason: 'its file is not a .md file in ~/' + PLANS_DIR }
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
