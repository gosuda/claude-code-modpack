import type { EngineInterface, On } from 'claude-code'
import { review, type ReviewResult } from '../core/judge'
import { notice } from '../core/judge.lib'
import type { Enabled, FeatureContext } from '../core/install'
import { oneLine } from '../core/receipts'
import { card, changeOf, configFolder, EDIT_TOOLS, holdMs, isAdvice, isClaudeFile, callKey, Overrides, skipLine, TurnChanges, type Label } from './edit-scorecard.lib'

/**
 * Reviews each change Edit, Write and NotebookEdit ask for, through the
 * judge's write route, before the call runs. An ERROR refuses the call, so
 * the file stays as it was; the same change asked for again goes through
 * unreviewed, so a judge that is wrong costs one retry, as Stop gate blocks
 * once. Claude Code's own bookkeeping in its
 * folder (CLAUDE_CONFIG_DIR, else ~/.claude), its projects/ and plans/, is
 * not reviewed (isClaudeFile). A WARN card reaches the model as the call's
 * context; every outcome shows the person a notice row.
 *
 * The hook matches the tools by name, so under Code Mode it hears a script's
 * calls too, and its context reaches the model (docs/spikes.md S1). A
 * review holds the call at most HOLD_MS; one that comes later lets the call
 * run, and its card goes to the model as a row on the edit's loop (main when
 * that loop has ended).
 * With the turn-end cadence, each loop's changes wait for its turn.complete
 * and go as rows, one review per file, never refusing. The judge's failure
 * never blocks: the call runs, and the notice says why.
 */
export function installEditScorecard(on: On, settings: Enabled<'edit_scorecard'>, fellBack: (note: string) => void, ctx: FeatureContext): void {
  const { judge } = ctx
  if (judge === undefined) throw new Error('no judge was set up for this load')
  const turns = settings.cadence === 'turn-end' ? new TurnChanges() : null
  const overrides = new Overrides()

  on('tool.call', { tool: EDIT_TOOLS }, async ($, e, next) => {
    const change = changeOf(e)
    if (change === null || isClaudeFile(change.file, await claudeFolder($, fellBack))) return next(e)
    if (turns !== null) {
      const result = await next(e)
      if (result.deny === undefined && result.isError !== true) turns.add(e.agentId, change)
      return result
    }
    const key = callKey(e)
    if (overrides.take(key)) return next(e)
    const pending = review($, judge, { route: 'write', file: change.file, text: change.text })
    const label: Label = { feature: 'Edit scorecard', target: change.file, when: { kind: 'in-time' } }
    const scored = await scoreOne($, pending, { ms: holdMs(next.budget.remainingMs), signal: next.signal }, label, e.agentId, fellBack, true)
    if (scored?.refused === true) {
      overrides.add(key)
      return { deny: scored.card }
    }
    const result = await next(e)
    if (scored === null || result.deny !== undefined || result.isError === true) return result
    return { ...result, context: [...(result.context ?? []), scored.card] }
  }).catch(($, e, next) => {
    // A failed review never blocks: the call runs.
    fellBack('an edit went unreviewed: ' + oneLine(next.error.message ?? next.error.kind))
    return next(e)
  })

  if (turns === null) return

  on('turn.complete', async ($, e, next) => {
    const delivered = turns.take(e.agentId).map((changed) => {
      const label: Label = { feature: 'Edit scorecard', target: changed.file, when: { kind: 'turn-end', edits: changed.edits } }
      // The loop has ended, so the model's rows go to main.
      return review($, judge, { route: 'write', file: changed.file, text: changed.text }).then((outcome) => showRows($, outcome, label, undefined, fellBack))
    })
    if (delivered.length > 0) await waitAtMost($, Promise.all(delivered), { ms: holdMs(next.budget.remainingMs), signal: next.signal })
    return next(e)
  }).catch(($, e, next) => {
    fellBack("a turn's edits went unreviewed: " + oneLine(next.error.message ?? next.error.kind))
    return next(e)
  })
}

/** Claude Code's own folder, read from the environment at each edit. While it is unknown, its bookkeeping is reviewed too, and a receipt says so. */
async function claudeFolder($: EngineInterface, fellBack: (note: string) => void): Promise<string | null> {
  const [configDir, home] = await Promise.all([$.env.get('CLAUDE_CONFIG_DIR'), $.env.get('HOME')])
  const folder = configFolder(configDir, home)
  if (folder === null) fellBack("Claude Code's folder is unknown (CLAUDE_CONFIG_DIR is not an absolute path, or HOME is not set), so its transcripts, memory and plans are reviewed too")
  return folder
}

/** How long a hook holds its call for a review: `ms` at most, and never past the dispatch's end, which `signal` marks. */
export type Hold = { readonly ms: number; readonly signal: AbortSignal }

/** A card the model reads with its call, and whether it refuses the call. */
export type Scored = { readonly card: string; readonly refused: boolean }

/**
 * Holds one review for the hold. In time, it shows the person the notice
 * and resolves the card the model reads on an ERROR or WARN, else null; with
 * `refuses`, an ERROR's card refuses the call. Late, or once the dispatch
 * ended, it resolves null and the outcome goes as rows when it comes, on the
 * loop `agentId` names. So each review reaches the model once at most, and
 * shows its notice once.
 */
export async function scoreOne(
  $: EngineInterface,
  pending: Promise<ReviewResult>,
  hold: Hold,
  label: Label,
  agentId: string | undefined,
  fellBack: (note: string) => void,
  refuses: boolean,
): Promise<Scored | null> {
  const settled = await waitAtMost($, pending, hold)
  if (settled === null) {
    pending
      .then((outcome) => showRows($, outcome, { ...label, when: { kind: 'late' } }, agentId, fellBack))
      .catch((error: unknown) => fellBack('a late scorecard was lost: ' + oneLine(error)))
    return null
  }
  const outcome = settled.value
  switch (outcome.kind) {
    case 'scorecard': {
      const refused = refuses && outcome.verdict === 'FAIL'
      const shown = card(refused ? { ...label, when: { kind: 'refused' } } : label, outcome)
      await noticeRow($, shown, fellBack)
      return isAdvice(outcome.verdict) ? { card: shown, refused } : null
    }
    case 'skipped':
      await skipped($, outcome.reason, label, fellBack)
      return null
    default: {
      const unknown: never = outcome
      return unknown
    }
  }
}

/**
 * The work's value, or null once the hold ends first: its time passed, or
 * its dispatch ended (an interrupt, or the hook's budget), when a card handed
 * back would be dropped. A clock that refuses the wait ends the hold too.
 */
async function waitAtMost<T>($: EngineInterface, work: Promise<T>, hold: Hold): Promise<{ readonly value: T } | null> {
  const done = work.then((value) => ({ value }))
  if (hold.ms <= 0 || hold.signal.aborted) return null
  const stop = new AbortController()
  const end = (): void => stop.abort()
  hold.signal.addEventListener('abort', end)
  const timeUp = $.clock.sleep(hold.ms, { signal: stop.signal }).then(
    () => null,
    () => null,
  )
  try {
    return await Promise.race([done, timeUp])
  } finally {
    hold.signal.removeEventListener('abort', end)
    stop.abort()
  }
}

/** An outcome that comes as rows: the notice, and on a FAIL or WARN the card as a row the model reads. */
async function showRows($: EngineInterface, outcome: ReviewResult, label: Label, agentId: string | undefined, fellBack: (note: string) => void): Promise<void> {
  switch (outcome.kind) {
    case 'scorecard': {
      const shown = card(label, outcome)
      await noticeRow($, shown, fellBack)
      if (isAdvice(outcome.verdict)) await modelRow($, shown, agentId, fellBack)
      return
    }
    case 'skipped':
      await skipped($, outcome.reason, label, fellBack)
      return
    default: {
      const unknown: never = outcome
      return unknown
    }
  }
}

async function skipped($: EngineInterface, reason: string, label: Label, fellBack: (note: string) => void): Promise<void> {
  // The receipt names no path, so the eight it keeps are eight causes.
  fellBack(notice(reason))
  await noticeRow($, skipLine(label, reason), fellBack)
}

/**
 * A notice row on main that the model never reads. It is named, since the
 * terminal draws a named row (its first line, dim; all of it in the verbose
 * view) and leaves an unnamed system row out.
 */
async function noticeRow($: EngineInterface, text: string, fellBack: (note: string) => void): Promise<void> {
  const stored = await $.session.append({ message: { type: 'system', name: 'cc-modpack.scorecard', content: [{ type: 'text', text }] } }).catch((error: unknown) => ({ deny: oneLine(error) }))
  if (stored.deny !== undefined) fellBack('a scorecard notice was not shown: ' + stored.deny)
}

/** A row the model reads with its loop's next request: on `agentId`'s loop while it runs, else on main. */
async function modelRow($: EngineInterface, text: string, agentId: string | undefined, fellBack: (note: string) => void): Promise<void> {
  if (agentId !== undefined) {
    const stored = await $.session.append({ message: { type: 'user', content: [{ type: 'text', text }] }, agentId }).catch((error: unknown) => ({ deny: oneLine(error) }))
    if (stored.deny === undefined) return
  }
  const stored = await $.session.append({ message: { type: 'user', content: [{ type: 'text', text }] } }).catch((error: unknown) => ({ deny: oneLine(error) }))
  if (stored.deny !== undefined) fellBack('a scorecard did not reach the model: ' + stored.deny)
}
