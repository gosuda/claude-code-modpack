import type { AgentSpawnArgs, AgentSpawnResult, EngineInterface, FsAncestor, FsAncestorsRequest, On, SessionMessage } from 'claude-code'
import { PLUGIN } from '../core/features'
import type { Enabled, FeatureContext } from '../core/install'
import type { Outbound } from '../core/outbound'
import { oneLine } from '../core/receipts'
import {
  advisory,
  Cadence,
  DESCRIPTION,
  MAX_FAILURES,
  MAX_TURNS,
  NoteGuard,
  PERMISSION_MODE,
  readAnswer,
  reviewPrompt,
  reviewText,
  Reviews,
  TOOLS,
  watchdogPrompt,
  type Ended,
  type Guidance,
  type Note,
  type Row,
  type TurnReason,
} from './turn-watchdog.lib'

// The agent type's name, spelled here so claude plugin validate lists it; Claude Code names it "<plugin>:watchdog".
const NAME = 'watchdog'
const AGENT = PLUGIN + ':' + NAME

// The person's guidance for the watchdog, read in each folder from the root down to the working directory.
const GUIDANCE_FILES: readonly string[] = ['WATCHDOG.md', '.claude/WATCHDOG.md']

// With no cursor, a review reads at most this many of the newest rows; the review text cuts them further.
const TAIL_ROWS = 256

// The reason a consumed report gives, in the debug log.
const CONSUMED = 'the Turn watchdog delivers its notes itself'

/**
 * The engine as the watchdog uses it after a hook hands it over. The engine's
 * own $ fits it; the kit never answers a spawn with an agent id, so a test
 * drives the review through a fake of its own.
 */
export type Host = {
  readonly agent: { readonly spawn: (args: AgentSpawnArgs) => Promise<AgentSpawnResult> }
  readonly session: {
    readonly messages: (args: { readonly after: string } | { readonly last: number }) => Promise<SessionMessage[] | { readonly deny: string }>
    readonly append: (args: { message: { type: 'user'; name: 'cc-modpack.watchdog'; content: { type: 'text'; text: string }[] } }) => Promise<{ readonly deny?: string | undefined }>
  }
  readonly fs: { readonly ancestors: (request: FsAncestorsRequest) => Promise<readonly FsAncestor[]> }
  readonly clock: { readonly now: () => Promise<number> }
  readonly prompt: { readonly submit: (input: { text: string; wait: false }) => Promise<{ readonly drop?: string | undefined }> }
  readonly ui: { readonly toast: (text: string) => void }
}

/** One load's watchdog: its settings, its receipts, its outbound gate and its state. */
export type Watchdog = {
  readonly settings: Enabled<'turn_watchdog'>
  readonly fellBack: (note: string) => void
  readonly outbound: Outbound
  readonly cadence: Cadence
  readonly reviews: Reviews
  readonly guard: NoteGuard
}

/** A watchdog with no review yet. */
export function watching(settings: Enabled<'turn_watchdog'>, fellBack: (note: string) => void, outbound: Outbound): Watchdog {
  return { settings, fellBack, outbound, cadence: new Cadence(settings.interval, settings.immuneTurns), reviews: new Reviews(), guard: new NoteGuard() }
}

/**
 * Every Nth main-loop turn that ends with an answer, starts the read-only
 * watchdog agent on the turns since its last review. Its notes pass the
 * guard, then go by severity: a nit is a toast, a concern a row the agent
 * reads with its next request, a blocker a prompt that starts a turn. A
 * cooldown follows a blocker (Cadence). The turn a blocker starts is not
 * counted, so the watchdog never reviews its way into a loop.
 *
 * The hooks hear the engine's own events (turn.complete, agent.report,
 * agent.offer), so they work the same with Code Mode on or off. The review
 * text, which holds the person's work, passes the outbound gate as it is sent.
 * A review that fails never blocks the session: it leaves a receipt, and three
 * in a row halt the watchdog for this load. The state lives in this closure,
 * so a reload starts it afresh.
 */
export function installTurnWatchdog(on: On, settings: Enabled<'turn_watchdog'>, fellBack: (note: string) => void, ctx: FeatureContext): void {
  const watchdog = watching(settings, fellBack, ctx.outbound)

  // Only the pack starts the watchdog: the model is never offered its type.
  on('agent.offer', { agent: AGENT }, () => ({ isOffered: false })).catch(() => ({ isOffered: false }))

  // A review starts inside the hook that asks for it. A spawn the pack makes
  // after its hook has returned skips the pack's own agent.spawn hooks (the
  // engine's re-entry rule), and Subagent routing must hear the watchdog's.
  on('turn.complete', { reason: /^/ }, async ($, e, next) => {
    if (e.agentId === undefined) await mainTurn($, watchdog, e.reason)
    else await answered($, watchdog, e.agentId, e.reason, e.answer)
    return next(e)
  }).catch(($, e, next) => {
    fellBack('a turn went unwatched: ' + oneLine(next.error.message ?? next.error.kind))
    return next(e)
  })

  // The watchdog's report never reaches the main conversation, which would
  // take a turn over it: its notes go by their own channels. A report whose
  // run gave no turn.complete still ends its review here. The catch consumes
  // too: a hook that fails before next lets the report through to main.
  on('agent.report', { subagentType: AGENT }, async ($, e) => {
    await reported($, watchdog, e)
    return { consumed: CONSUMED }
  }).catch(() => ({ consumed: CONSUMED }))
}

/** Registers the watchdog's agent type: read-only tools, the model the settings name, and its prompt. */
export async function startTurnWatchdog($: EngineInterface, settings: Enabled<'turn_watchdog'>, fellBack: (reason: string) => void): Promise<void> {
  const { agent } = await $.agent.register({
    name: NAME,
    description: DESCRIPTION,
    prompt: watchdogPrompt(settings.maxNotes),
    tools: TOOLS,
    model: settings.model,
    permissionMode: PERMISSION_MODE,
    maxTurns: MAX_TURNS,
  })
  if (agent !== AGENT) fellBack('the watchdog registered as ' + agent + ', not ' + AGENT + ', so no review can start it')
}

/** One main-loop turn ended: starts a review when one is due. Never rejects. */
export async function mainTurn($: Host, w: Watchdog, reason: TurnReason): Promise<void> {
  if (!w.cadence.mainTurn(reason)) return
  let now: number
  try {
    now = await $.clock.now()
  } catch (error) {
    w.fellBack('a review did not start: the clock could not be read: ' + oneLine(error))
    return
  }
  const asked = w.reviews.ask(now)
  if (asked.kind !== 'start') return
  if (asked.abandoned !== null) w.fellBack('a review failed: ' + asked.abandoned)
  await review($, w)
}

/** A subagent's turn ended: the running review's watchdog has answered. Never rejects. */
export async function answered($: Host, w: Watchdog, agentId: string, reason: TurnReason, answer: string): Promise<void> {
  if (w.reviews.take(agentId)) await settle($, w, ending($, w, reason, answer))
}

/**
 * The watchdog's report: it ends the running review when the agent's
 * turn.complete never did. A blocker cannot start a turn from here (the
 * engine refuses a prompt from an agent.report hook), so it is lost with a
 * receipt. Never rejects.
 */
export async function reported($: Host, w: Watchdog, report: { readonly agentId: string; readonly status: 'completed' | 'failed' | 'stopped'; readonly text: string }): Promise<void> {
  if (!w.reviews.take(report.agentId)) return
  await settle($, w, report.status === 'completed' ? ending($, w, 'answer', report.text) : { kind: 'failed', reason: 'the watchdog ' + report.status + ' before it answered' })
}

/** Runs one review up to its agent's start. It ends here when it cannot start; else the agent's answer ends it. Never rejects. */
async function review($: Host, w: Watchdog): Promise<void> {
  let ended: Ended | null
  try {
    ended = await spawnReview($, w)
  } catch (error) {
    ended = { kind: 'failed', reason: oneLine(error) }
  }
  if (ended !== null) await settle($, w, ended)
}

/** Reads the turns since the last review and starts the watchdog on them; null once it runs. */
async function spawnReview($: Host, w: Watchdog): Promise<Ended | null> {
  const text = reviewText(await rowsToReview($, w))
  if (text === '') return { kind: 'nothing' }
  const guidance = await guidanceOf($, w)
  let prompt: string
  try {
    prompt = w.outbound.redact(reviewPrompt(text, guidance))
  } catch {
    return { kind: 'skipped', reason: 'the outbound gate is closed until Secret masking reopens' }
  }
  // The clock is read first, so the review waits on its agent as soon as the spawn resolves: an answer can come at once.
  const now = await $.clock.now()
  const started = await $.agent.spawn({ subagentType: AGENT, prompt, description: 'Turn watchdog review' })
  if (started.deny !== undefined) return { kind: 'failed', reason: 'the watchdog could not start: ' + oneLine(started.deny) }
  if (started.agentId === undefined) return { kind: 'failed', reason: 'the watchdog started with no agent id, so its answer cannot be read' }
  w.reviews.spawned(started.agentId, now)
  return null
}

/** The main conversation's rows after the cursor; with none, or once its row is gone, the newest rows. */
async function rowsToReview($: Host, w: Watchdog): Promise<readonly Row[]> {
  const cursor = w.reviews.cursor()
  if (cursor !== null) {
    const after = await $.session.messages({ after: cursor })
    if (Array.isArray(after)) {
      w.reviews.reading(after.at(-1)?.uuid ?? cursor)
      return after
    }
    // The row is gone: a clear, a rewind or a compaction. The notes were about what went with it.
    w.reviews.lostCursor()
    w.guard.reset()
  }
  const newest = await $.session.messages({ last: TAIL_ROWS })
  if (!Array.isArray(newest)) throw new Error('the transcript could not be read: ' + newest.deny)
  w.reviews.reading(newest.at(-1)?.uuid ?? null)
  return newest
}

/** The person's WATCHDOG.md files, root first; none when they cannot be read, with a receipt. */
async function guidanceOf($: Host, w: Watchdog): Promise<readonly Guidance[]> {
  try {
    const found = await $.fs.ancestors({ names: GUIDANCE_FILES })
    return found.map((file) => ({ path: file.dir + '/' + file.name, content: file.content }))
  } catch (error) {
    w.fellBack('WATCHDOG.md files could not be read: ' + oneLine(error))
    return []
  }
}

/** How the review ends on its agent's answer: the notes are admitted and sent on. */
function ending($: Host, w: Watchdog, reason: TurnReason, answer: string): Ended {
  switch (reason) {
    case 'answer': {
      const read = readAnswer(answer)
      if (read.kind === 'malformed') return { kind: 'failed', reason: read.reason }
      deliver($, w, w.guard.admit(read.notes, w.settings.minSeverity, w.settings.maxNotes))
      return { kind: 'delivered' }
    }
    case 'aborted':
      // Someone stopped the watchdog: no fault of its own, and nothing to say.
      return { kind: 'nothing' }
    case 'refusal':
    case 'error':
      return { kind: 'failed', reason: 'the watchdog ended with ' + (reason === 'error' ? 'an API error' : 'a refusal') }
    default: {
      const unknown: never = reason
      return unknown
    }
  }
}

/** Ends the running review: its receipt, then the review asked for meanwhile, or the halt. Never rejects. */
async function settle($: Host, w: Watchdog, ended: Ended): Promise<void> {
  switch (ended.kind) {
    case 'delivered':
    case 'nothing':
      break
    case 'skipped':
      w.fellBack('a review was skipped: ' + ended.reason)
      $.ui.toast(PLUGIN + ': Turn watchdog review skipped: ' + ended.reason + '.')
      break
    case 'failed':
      w.fellBack('a review failed: ' + ended.reason)
      break
    default: {
      const unknown: never = ended
      return unknown
    }
  }
  const after = w.reviews.end(ended)
  switch (after.kind) {
    case 'idle':
      return
    case 'start':
      await review($, w)
      return
    case 'halted':
      w.fellBack('stopped after ' + MAX_FAILURES + ' failed reviews in a row; it starts again when the pack reloads (switch it off and on in /config)')
      $.ui.toast(PLUGIN + ': Turn watchdog stopped after ' + MAX_FAILURES + ' failed reviews in a row. Run /modpack.')
      return
    default: {
      const unknown: never = after
      return unknown
    }
  }
}

/**
 * Sends each note by its channel (Cadence): nits as toasts, concerns as one
 * row the agent reads with its next request, blockers as one prompt. Not
 * awaited: a prompt enters only after any prompt queued before it, and its
 * own turn is marked as it enters. A note that is not delivered is
 * forgotten, so a later review may raise it again.
 */
function deliver($: Host, w: Watchdog, notes: readonly Note[]): void {
  const rows: Note[] = []
  const prompts: Note[] = []
  for (const note of notes) {
    const channel = w.cadence.channel(note.severity)
    switch (channel) {
      case 'toast':
        $.ui.toast(PLUGIN + ': Turn watchdog nit: ' + note.note)
        break
      case 'row':
        rows.push(note)
        break
      case 'prompt':
        prompts.push(note)
        break
      default: {
        const unknown: never = channel
        return unknown
      }
    }
  }
  if (rows.length > 0) {
    $.session.append({ message: { type: 'user', name: 'cc-modpack.watchdog', content: [{ type: 'text', text: advisory(rows) }] } }).then(
      (stored) => {
        if (stored.deny !== undefined) lost(w, rows, stored.deny)
      },
      (error: unknown) => lost(w, rows, oneLine(error)),
    )
  }
  if (prompts.length > 0) {
    w.cadence.blockerSent()
    $.prompt.submit({ text: advisory(prompts), wait: false }).then(
      (entered) => {
        if (entered.drop === undefined) {
          w.cadence.blockerEntered()
          return
        }
        w.cadence.blockerDropped()
        lost(w, prompts, entered.drop)
      },
      (error: unknown) => {
        w.cadence.blockerDropped()
        lost(w, prompts, oneLine(error))
      },
    )
  }
}

function lost(w: Watchdog, notes: readonly Note[], why: string): void {
  w.guard.forget(notes)
  w.fellBack(notes.length + (notes.length === 1 ? ' note was' : ' notes were') + ' not delivered: ' + oneLine(why))
}
