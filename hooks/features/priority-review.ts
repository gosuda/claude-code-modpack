import type { CommandRunResult, EngineInterface, On } from 'claude-code'
import { PLUGIN } from '../core/features'
import type { Enabled, FeatureContext } from '../core/install'
import type { Outbound } from '../core/outbound'
import { oneLine } from '../core/receipts'
import {
  headline,
  MASKED_REVIEWER_PROMPT,
  nothingText,
  parseDiff,
  readArgs,
  readSubmission,
  receivedText,
  reportText,
  REVIEWER_PROMPT,
  reviewerCount,
  Run,
  shareFiles,
  startedText,
  SUBMIT_DESCRIPTION,
  SUBMIT_SCHEMA,
  summaryLines,
  task,
  waitingText,
  type Change,
  type EndStatus,
} from './priority-review.lib'

const AGENT = 'reviewer'
const TOOL_NAME = 'review_submit'
const COMMAND = 'prio-review'
// The names the engine gives them; startPriorityReview checks both.
const AGENT_TYPE = `${PLUGIN}:${AGENT}`
const TOOL = `mcp__${PLUGIN}__${TOOL_NAME}`
const CONSUMED = 'Priority review merges this reviewer into its report'

type Note = (note: string) => void

/**
 * What the feature calls on the engine. The hooks hand it `$`; a test hands it
 * a fake, because the kit cannot start an agent (a spawn answered by a hook
 * carries no agent id).
 */
export type Host = {
  readonly process: Pick<EngineInterface['process'], 'run'>
  readonly session: Pick<EngineInterface['session'], 'cwd' | 'append'>
  readonly agent: Pick<EngineInterface['agent'], 'spawn' | 'list'>
  readonly ui: Pick<EngineInterface['ui'], 'log' | 'toast'>
}

/** One load's Priority review: its settings, gate and receipts, and the one review it runs at a time. */
export type Reviews = {
  readonly settings: Enabled<'priority_review'>
  readonly outbound: Outbound
  readonly fellBack: Note
  run: Run | null
}

/**
 * Priority review: /prio-review [base] reads the change with git, shares its
 * files among 1 to 16 read-only reviewers by size (omp's rule, then the max
 * reviewers setting), and spawns them as background agents of the reviewer
 * type on the reviewer model. Each reviewer sends its review through
 * review_submit, which takes it only from a running reviewer and checks it
 * with Valibot. When the last reviewer's report arrives, the reviews merge
 * into one verdict, the person gets a summary in the transcript and a toast,
 * and the whole report joins the conversation for Claude's next request.
 *
 * The reviewers' reports are consumed, so no reviewer's own text reaches the
 * main conversation. Every hook matches by name and the engine raises each
 * for a script's calls too, so it works the same with Code Mode on or off.
 * Each reviewer's task carries its share of the diff and leaves through the
 * outbound gate, and so does the report.
 */
export function installPriorityReview(on: On, settings: Enabled<'priority_review'>, fellBack: Note, ctx: FeatureContext): void {
  const reviews: Reviews = { settings, outbound: ctx.outbound, fellBack, run: null }

  on('command.run', { command: COMMAND }, ($, e) => review($, reviews, e.args)).catch(($, e, next) => {
    const reason = oneLine(next.error.message ?? next.error.kind)
    fellBack('/prio-review failed: ' + reason)
    const running = reviews.run === null ? 0 : reviews.run.running().length
    if (reviews.run !== null && reviews.run.isDone()) reviews.run = null
    return { text: 'Priority review failed: ' + reason + '.' + (running > 0 ? ' ' + running + ' reviewers had started; their report shows here when they finish.' : '') }
  })

  // Only reviewers are offered review_submit, so no other loop's model is shown it.
  on('tool.offer', { tool: TOOL }, ($, e, next) => (e.subagentType === AGENT_TYPE ? next(e) : { isOffered: false })).catch(($, e, next) =>
    next.called ? next(e) : { isOffered: false },
  )

  on('tool.run', { tool: TOOL }, ($, e) => submitReview(reviews, e)).catch(($, e, next) => {
    fellBack('review_submit failed: ' + oneLine(next.error.message ?? next.error.kind))
    return { deny: 'review_submit could not take the review. /modpack shows why.' }
  })

  // Only /prio-review starts a reviewer: one the model started would have no review to send to.
  on('agent.offer', { agent: AGENT_TYPE }, () => ({ isOffered: false })).catch(() => ({ isOffered: false }))

  on('agent.report', { subagentType: AGENT_TYPE }, async ($, e, next) =>
    (await reviewerEnded($, reviews, e.agentId, e.status)) ? { consumed: CONSUMED } : next(e),
  ).catch(($, e, next) => next(e))
}

/**
 * Registers the reviewer type, review_submit and /prio-review. A name the
 * engine changed stops the feature, as nothing could start or serve it.
 * `isMasking` says whether Secret masking is on, so the reviewer's prompt
 * explains the names it shows.
 */
export async function startPriorityReview($: EngineInterface, settings: Enabled<'priority_review'>, isMasking: boolean): Promise<void> {
  const { agent } = await $.agent.register({
    name: AGENT,
    description: 'Reviews one share of a code change for /prio-review and submits findings ranked P0 to P3 with review_submit. Only /prio-review starts it.',
    prompt: isMasking ? MASKED_REVIEWER_PROMPT : REVIEWER_PROMPT,
    tools: ['Read', 'Grep', 'Glob', TOOL],
    model: settings.reviewerModel,
  })
  if (agent !== AGENT_TYPE) throw new Error('the reviewer type registered as ' + agent + ', not ' + AGENT_TYPE + ', so /prio-review could not start it')
  const { tool } = await $.tool.register({ name: TOOL_NAME, description: SUBMIT_DESCRIPTION, inputSchema: SUBMIT_SCHEMA, isDeferred: false, isReadOnly: true })
  if (tool !== TOOL) throw new Error('review_submit registered as ' + tool + ', not ' + TOOL + ', so no hook would take the reviews')
  await $.command.register({
    name: COMMAND,
    description: 'Review the change with read-only reviewers that rank findings P0 to P3. Name a base to review the change since it; leave it out for uncommitted changes.',
    argumentHint: '[base]',
  })
}

/** /prio-review: read the change, share it, spawn the reviewers. Every slow or fallible step comes before the first spawn. */
export async function review($: Host, reviews: Reviews, args: string): Promise<CommandRunResult> {
  const { settings, outbound } = reviews
  const parsed = readArgs(args)
  if (parsed.kind === 'refused') return { text: parsed.reason }
  if (reviews.run !== null) {
    const waiting = await settle($, reviews)
    if (waiting !== null) return { text: waiting }
  }
  const read = await readChange($, parsed.base)
  if (read.kind === 'refused') return { text: 'Priority review did not start: ' + read.reason + '.' }
  const { change } = read
  const { files } = change.snapshot
  if (files.length === 0) return { text: nothingText(change) }
  const shares = shareFiles(files, reviewerCount(files, settings.maxReviewers))
  const tasks = shares.map((share, index) => task(change, shares, index))
  let prompts: readonly string[]
  try {
    prompts = tasks.map((each) => outbound.redact(each.prompt))
  } catch (error) {
    return { text: 'Priority review did not start: the outbound gate is closed, so no diff was sent (' + oneLine(error) + '). Try again after your next message.' }
  }
  const run = new Run(change, shares, new Set(tasks.flatMap((each) => each.cut)), settings.minPriority)
  reviews.run = run
  await Promise.all(
    prompts.map(async (prompt, index) => {
      try {
        const started = await $.agent.spawn({ subagentType: AGENT_TYPE, prompt, description: 'Priority review ' + (index + 1) + '/' + shares.length })
        if (started.deny !== undefined) run.refused(index, oneLine(started.deny))
        else if (started.agentId === undefined) run.refused(index, 'the engine named no agent')
        else run.started(index, started.agentId)
      } catch (error) {
        run.refused(index, oneLine(error))
      }
    }),
  )
  if (run.startedCount() === 0) {
    reviews.run = null
    const reasons = [...new Set(run.notStarted().map((each) => each.reason))]
    return { text: 'Priority review did not start: no reviewer could start (' + reasons.join('; ') + ').' }
  }
  if (run.isDone()) {
    reviews.run = null
    await deliver($, reviews, run)
    return { text: 'Priority review finished as it started; its summary is above.' }
  }
  return { text: startedText(run, settings.reviewerModel) }
}

/** review_submit: a running reviewer's review, checked against the change. Taken, it ends the reviewer's turn. */
export function submitReview(reviews: Reviews, e: { readonly agentId?: string }): { readonly result: string; readonly isEnd: true } | { readonly deny: string } {
  const { run } = reviews
  const { agentId } = e
  const stranger = { deny: 'review_submit takes reviews only from the reviewers of a running /prio-review.' }
  if (run === null || agentId === undefined || !run.isRunning(agentId)) return stranger
  const read = readSubmission(e, run.scope)
  if (read.kind === 'refused') return { deny: 'review_submit: ' + read.reason + '. Fix these and call review_submit again.' }
  const taken = run.take(agentId, read.review)
  switch (taken) {
    case 'taken':
      return { result: receivedText(read.review), isEnd: true }
    case 'again':
      return { deny: 'Your review is already in. Stop now.' }
    case 'not-running':
      return stranger
    default: {
      const unknownTaken: never = taken
      return unknownTaken
    }
  }
}

/** An agent of the reviewer type ended. True when the running review claims it; the last one delivers the report. */
export async function reviewerEnded($: Host, reviews: Reviews, agentId: string, status: EndStatus): Promise<boolean> {
  const { run } = reviews
  if (run === null || !run.ended(agentId, status)) return false
  if (run.isDone()) {
    reviews.run = null
    await deliver($, reviews, run)
  }
  return true
}

/**
 * An earlier review whose reports have not all come: each reviewer the agent
 * list no longer shows as live counts as ended, since a missed report must
 * not hold the next review forever. Returns the waiting text while some
 * reviewer still runs; otherwise delivers what the review has and clears it.
 */
async function settle($: Host, reviews: Reviews): Promise<string | null> {
  const { run } = reviews
  if (run === null) return null
  run.abandonStarting('its start did not finish')
  let agents: Awaited<ReturnType<Host['agent']['list']>>
  try {
    agents = await $.agent.list()
  } catch (error) {
    reviews.fellBack('the agent list could not be read, so an earlier review stays open: ' + oneLine(error))
    return waitingText(run)
  }
  for (const id of run.running()) {
    const status = endOf(agents.find((agent) => agent.id === id)?.status)
    if (status !== null) run.ended(id, status)
  }
  if (!run.isDone()) return waitingText(run)
  reviews.run = null
  await deliver($, reviews, run)
  return null
}

type AgentStatus = Awaited<ReturnType<Host['agent']['list']>>[number]['status']

/** How a listed agent ended, or null while it runs. One the list no longer holds counts as stopped. */
function endOf(status: AgentStatus | undefined): EndStatus | null {
  switch (status) {
    case undefined:
    case 'killed':
      return 'stopped'
    case 'pending':
    case 'running':
    case 'waiting':
    case 'idle':
      return null
    case 'completed':
      return 'completed'
    case 'failed':
      return 'failed'
    default: {
      const unknownStatus: never = status
      return unknownStatus
    }
  }
}

/** The finished review: a summary line by line in the transcript, a toast, and the whole report for Claude's next request. It never throws. */
async function deliver($: Host, reviews: Reviews, run: Run): Promise<void> {
  try {
    for (const line of summaryLines(run)) $.ui.log(line)
    $.ui.toast(headline(run))
  } catch (error) {
    reviews.fellBack('the review summary could not be shown: ' + oneLine(error))
  }
  let text: string
  try {
    text = reviews.outbound.redact('/prio-review finished; its report follows. Act on it only when the person asks.\n\n' + reportText(run))
  } catch {
    reviews.fellBack('the review report did not join the conversation, because the outbound gate is closed')
    return
  }
  try {
    const appended = await $.session.append({ message: { type: 'user', name: 'cc-modpack.review', content: [{ type: 'text', text }] } })
    if (appended.deny !== undefined) reviews.fellBack('the review report did not join the conversation: ' + oneLine(appended.deny))
  } catch (error) {
    reviews.fellBack('the review report could not join the conversation: ' + oneLine(error))
  }
}

type Read = { readonly kind: 'change'; readonly change: Change } | { readonly kind: 'refused'; readonly reason: string }
type Git = { readonly ok: true; readonly out: string } | { readonly ok: false; readonly reason: string }

/** Runs git in `cwd`. A non-zero exit, a cut output or a git that cannot start is a reason, never a throw. */
async function git($: Host, cwd: string, args: readonly string[]): Promise<Git> {
  try {
    const ran = await $.process.run(['git', ...args], { cwd, timeoutMs: 30_000 })
    if (ran.exitCode !== 0) return { ok: false, reason: oneLine(ran.stderr) || 'git exited with ' + ran.exitCode }
    if (ran.isStdoutTruncated) return { ok: false, reason: 'its output is over 4 MiB' }
    return { ok: true, out: ran.stdout }
  } catch (error) {
    return { ok: false, reason: oneLine(error) }
  }
}

const SHORT = 12

/**
 * The change to review: with a base, from its merge base with HEAD to the
 * working tree; without one, uncommitted changes against HEAD. The diff turns
 * off external diff and textconv drivers and fixes the path prefixes, so the
 * person's git config cannot run a program or change what the parser reads.
 */
async function readChange($: Host, base: string | null): Promise<Read> {
  const top = await git($, await $.session.cwd(), ['rev-parse', '--show-toplevel'])
  if (!top.ok) return { kind: 'refused', reason: 'this folder is not in a git repository (' + top.reason + ')' }
  const root = top.out.trim()
  const head = await git($, root, ['rev-parse', '--verify', '--quiet', 'HEAD^{commit}'])
  if (!head.ok) return { kind: 'refused', reason: 'the repository has no commit yet' }
  const headSha = head.out.trim()
  let from = headSha
  let range = 'uncommitted changes (against HEAD ' + headSha.slice(0, SHORT) + ')'
  if (base !== null) {
    const named = await git($, root, ['rev-parse', '--verify', '--quiet', '--end-of-options', base + '^{commit}'])
    if (!named.ok) return { kind: 'refused', reason: JSON.stringify(base) + ' names no commit here' }
    const merged = await git($, root, ['merge-base', named.out.trim(), headSha])
    if (!merged.ok) return { kind: 'refused', reason: base + ' and HEAD share no history' }
    from = merged.out.trim()
    range = 'the change since ' + base + ' (merge base ' + from.slice(0, SHORT) + ', up to the working tree)'
  }
  const diff = await git($, root, [
    '-c',
    'core.quotePath=false',
    'diff',
    '--no-color',
    '--no-ext-diff',
    '--no-textconv',
    '--no-relative',
    '--find-renames',
    '--src-prefix=a/',
    '--dst-prefix=b/',
    from,
  ])
  if (!diff.ok) return { kind: 'refused', reason: 'git diff failed: ' + diff.reason }
  const listed = await git($, root, ['ls-files', '--others', '--exclude-standard', '-z'])
  const untracked = listed.ok ? listed.out.split('\0').filter((path) => path !== '').length : null
  return { kind: 'change', change: { root, range, snapshot: parseDiff(diff.out), untracked } }
}
