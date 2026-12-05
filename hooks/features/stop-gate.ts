import type { On } from 'claude-code'
import type { Enabled, FeatureContext } from '../core/install'
import { review } from '../core/judge'
import { oneLine } from '../core/receipts'
import { outcomeOf, readStop, renderTranscript, skipOf, type Outcome } from './stop-gate.lib'

/**
 * Reviews the finished turn with the judge at classic.Stop, and blocks the
 * stop once when the review FAILs. The block's scorecard reaches Claude,
 * which goes on with it. Its next stop carries stop_hook_active and settles
 * unreviewed, so the gate blocks once per stop chain (dstack-reflector's
 * respond_stop).
 *
 * A failure never blocks: a skipped review, and the .catch, let the stop
 * settle, show a toast and leave a /modpack receipt. So does an interrupt: the
 * wait for the judge ends when next.signal aborts, not at the judge's 90 s
 * deadline. The judge settings ride ctx.judge (core/judge.ts), so this
 * feature has no settings of its own.
 */
export function installStopGate(on: On, settings: Enabled<'stop_gate'>, fellBack: (note: string) => void, ctx: FeatureContext): void {
  const { judge } = ctx
  if (judge === undefined) throw new Error('no judge was made for this load')

  on('classic.Stop', async ($, e, next) => {
    const stop = readStop(e)
    let outcome: Outcome
    switch (stop.kind) {
      case 'settle':
        return next(e)
      case 'malformed':
        outcome = skipOf('the Stop event was malformed')
        break
      case 'review':
      case 'transcript': {
        // The session's own rows, not a file named by the payload.
        const text = stop.kind === 'review' ? stop.text : renderTranscript(await $.session.messages())
        // Nothing to review, as respond_stop settles with no transcript.
        if (text.trim() === '') return next(e)
        const result = await untilAborted(review($, judge, { route: 'stop', text }), next.signal)
        outcome = result === null ? skipOf('the stop was interrupted') : outcomeOf(result)
        break
      }
      default: {
        const unknown: never = stop
        return unknown
      }
    }
    $.ui.toast(outcome.toast)
    switch (outcome.kind) {
      case 'block':
        return { block: outcome.reason }
      case 'skip':
        fellBack(outcome.receipt)
        return next(e)
      case 'settle':
        return next(e)
      default: {
        const unknown: never = outcome
        return unknown
      }
    }
  }).catch(($, e, next) => {
    // A failure never blocks: the stop settles unreviewed.
    const skip = skipOf('the Stop gate failed: ' + oneLine(next.error.message ?? next.error.kind))
    fellBack(skip.receipt)
    $.ui.toast(skip.toast)
    return next(e)
  })
}

/** The work's value, or null once the signal aborts: the person interrupted, or a hook above settled first. */
async function untilAborted<T>(work: Promise<T>, signal: AbortSignal): Promise<T | null> {
  if (signal.aborted) return null
  let end = (): void => {}
  const aborted = new Promise<null>((resolve) => {
    end = () => resolve(null)
    signal.addEventListener('abort', end)
  })
  try {
    return await Promise.race([work, aborted])
  } finally {
    signal.removeEventListener('abort', end)
  }
}
