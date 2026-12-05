import type { EngineInterface } from 'claude-code'
import type { Enabled } from '../core/install'
import { oneLine } from '../core/receipts'

type Privacy = Enabled<'privacy'>
/** One variable Privacy's settings chose, and why it was not set, or null once it is 1. */
type Outcome = { readonly name: string; readonly refused: string | null }

/**
 * Sets the variables Privacy's settings choose, for this process and every
 * process it starts after. Claude Code's first-party event logger reads
 * DISABLE_TELEMETRY each time it would send, so a set at session start, or at
 * the reload that switches Privacy on, stops its batches for the rest of the
 * session (docs/spikes.md S7). A refused set leaves a receipt. The row note
 * says what applies now, what waits for the next start and what Privacy does
 * not touch.
 */
export async function startPrivacy(
  $: EngineInterface,
  settings: Privacy,
  fellBack: (reason: string) => void,
  note: (text: string) => void,
): Promise<void> {
  const chosen = await Promise.all([
    settings.analyticsOff ? attempt('DISABLE_TELEMETRY', () => $.env.set('DISABLE_TELEMETRY', '1')) : null,
    settings.errorReportingOff ? attempt('DISABLE_ERROR_REPORTING', () => $.env.set('DISABLE_ERROR_REPORTING', '1')) : null,
  ])
  const outcomes = chosen.flatMap((outcome) => (outcome === null ? [] : [outcome]))
  for (const { refused } of outcomes) if (refused !== null) fellBack(refused)
  note(rowNote(outcomes))
}

// The engine answers a refused set with { deny }; a hook's own deny rejects instead.
async function attempt(name: string, set: () => Promise<{ readonly deny?: string }>): Promise<Outcome> {
  try {
    const { deny } = await set()
    return { name, refused: deny === undefined ? null : name + ' is not set: ' + deny }
  } catch (error) {
    return { name, refused: name + ' is not set: ' + oneLine(error) }
  }
}

function rowNote(outcomes: readonly Outcome[]): string {
  const set = outcomes.filter((outcome) => outcome.refused === null).map((outcome) => outcome.name + '=1')
  const unset = outcomes.filter((outcome) => outcome.refused !== null).map((outcome) => outcome.name)
  const now: string[] = []
  if (outcomes.length === 0) now.push('both settings are off, so it sets nothing')
  if (set.length > 0) now.push(set.join(' and ') + ' now')
  if (unset.length > 0) now.push(unset.join(' and ') + ' not set')
  return [
    ...now,
    'switching off applies at the next start',
    "not touched: server-side usage accounting, other tools' telemetry, OpenTelemetry export",
  ].join('; ')
}
