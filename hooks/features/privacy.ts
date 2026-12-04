import type { EngineInterface, On } from 'claude-code'
import type { Enabled } from '../core/install'
import { oneLine } from '../core/receipts'

type Privacy = Enabled<'privacy'>

/**
 * Sets the variables Privacy's settings choose, for this process and every
 * process it starts after. Claude Code's first-party event logger reads
 * DISABLE_TELEMETRY each time it would send, so a set at session start, or at
 * the reload that switches Privacy on, stops its batches for the rest of the
 * session (docs/spikes.md S7). A refused set leaves a receipt.
 */
export async function startPrivacy($: EngineInterface, settings: Privacy, fellBack: (note: string) => void): Promise<void> {
  const refusals = await Promise.all([
    settings.analyticsOff ? refusal('DISABLE_TELEMETRY', () => $.env.set('DISABLE_TELEMETRY', '1')) : null,
    settings.errorReportingOff ? refusal('DISABLE_ERROR_REPORTING', () => $.env.set('DISABLE_ERROR_REPORTING', '1')) : null,
  ])
  for (const note of refusals) if (note !== null) fellBack(note)
}

// The engine answers a refused set with { deny }; a hook's own deny rejects instead.
async function refusal(name: string, set: () => Promise<{ readonly deny?: string }>): Promise<string | null> {
  try {
    const { deny } = await set()
    return deny === undefined ? null : name + ' is not set: ' + deny
  } catch (error) {
    return name + ' is not set: ' + oneLine(error)
  }
}

type Chosen = { readonly name: string; readonly what: string; readonly isSet: boolean }

function nowLine(chosen: readonly Chosen[]): string {
  if (chosen.length === 0) return 'both Privacy settings are off, so it sets nothing.'
  const set = chosen.filter((item) => item.isSet)
  const unset = chosen.filter((item) => !item.isSet)
  const sentences: string[] = []
  if (set.length > 0) {
    const isPlural = set.length > 1
    const names = set.map((item) => item.name + '=1 (' + item.what + ')').join(' and ')
    sentences.push(names + (isPlural ? ' are' : ' is') + ' set for the rest of this session, and processes started since inherit ' + (isPlural ? 'them.' : 'it.'))
  }
  if (unset.length > 0) {
    const names = unset.map((item) => item.name).join(' and ')
    sentences.push(names + (unset.length > 1 ? ' are' : ' is') + ' not set to 1; a refusal shows in the Privacy row above.')
  }
  return sentences.join(' ')
}

/** Adds a Privacy section to /modpack: what applies now, what applies at the next start, and what Privacy does not touch. */
export function installPrivacy(on: On, settings: Privacy): void {
  on('command.run', { command: 'modpack' }, async ($, e, next) => {
    const shown = await next(e)
    if (shown.text === undefined) return shown
    const [telemetry, errorReporting] = await Promise.all([$.env.get('DISABLE_TELEMETRY'), $.env.get('DISABLE_ERROR_REPORTING')])
    const chosen: Chosen[] = []
    if (settings.analyticsOff) chosen.push({ name: 'DISABLE_TELEMETRY', what: 'analytics events', isSet: telemetry === '1' })
    if (settings.errorReportingOff) chosen.push({ name: 'DISABLE_ERROR_REPORTING', what: 'error reports', isSet: errorReporting === '1' })
    const section = [
      'Privacy',
      '  Now: ' + nowLine(chosen),
      '  Next start: Privacy writes no settings file. It sets its variables again at each start while it is on, and switching it or a setting off takes effect at the next start.',
      "  Not touched: server-side usage accounting, other tools' telemetry and usage polling, and OpenTelemetry export (CLAUDE_CODE_ENABLE_TELEMETRY).",
    ]
    return { ...shown, text: shown.text + '\n\n' + section.join('\n') }
  }).catch(($, e, next) => next(e))
}
