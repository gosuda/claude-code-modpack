import type { EngineInterface, On } from 'claude-code'
import { CALL_AGENTS } from '../core/calls'
import { ask, type JudgeClient } from '../core/judge'
import { notice } from '../core/judge.lib'
import type { Enabled, FeatureContext } from '../core/install'
import { oneLine } from '../core/receipts'
import { loadRules, type RuleBook } from '../core/rules'
import type { Target } from '../core/rules.lib'
import { EDIT_TOOLS } from './edit-scorecard.lib'
import {
  candidates,
  capped,
  hitsOf,
  judgedRules,
  noticeOf,
  pathsOf,
  questionsOf,
  Repeats,
  skipOf,
  subjectOf,
  unseen,
  warningOf,
  written,
  type Output,
} from './judged-rules.lib'

/** What one load's judgments share. */
type Judging = {
  readonly judge: JudgeClient
  readonly rules: RuleBook
  readonly threshold: number
  readonly repeats: Repeats
  /** Each cause of a skipped judgment the person was shown in this load: each shows once, and /modpack keeps it. */
  readonly shown: Set<string>
  readonly fellBack: (note: string) => void
}

/** What a finished output was, before its agent and paths are known. */
type Finished = { readonly kind: 'reply'; readonly text: string } | { readonly kind: 'edit'; readonly tool: string; readonly path: string; readonly text: string }

/**
 * Asks the judge each rule with a question about the turn's answer and about
 * each edit that ran: omp's judged rules. A rule the judge says yes to, at
 * or above the threshold, becomes a warning the model reads with its loop's
 * next request, and a notice the person sees at once. Nothing is held or
 * rewritten: the edit keeps its result and the turn ends as it would.
 *
 * The edit hook matches the tools by name, so under Code Mode it hears a
 * script's edits too (docs/spikes.md S1). Reasoning and other tool calls are
 * not judged; /modpack counts the rules only they would reach.
 *
 * A judge that fails never blocks: the person sees each cause once per load,
 * and /modpack keeps it. Each rule warns again only as its repeatMode
 * allows; a new conversation (startup, resume, clear) forgets the warnings.
 */
export function installJudgedRules(on: On, settings: Enabled<'judged_rules'>, fellBack: (note: string) => void, ctx: FeatureContext): void {
  const { judge, rules } = ctx
  if (judge === undefined) throw new Error('no judge was set up for this load')
  if (rules === undefined) throw new Error('no rule book was set up for this load')
  const judging: Judging = { judge, rules, threshold: settings.threshold, repeats: new Repeats(), shown: new Set(), fellBack }

  on('tool.call', { tool: EDIT_TOOLS }, async ($, e, next) => {
    const result = await next(e)
    if (result.deny !== undefined || result.isError === true) return result
    const change = written(e)
    // Not awaited: the edit goes on, and the verdict comes as rows.
    if (change !== null) judgeLater($, judging, { kind: 'edit', tool: e.tool, ...change }, e.agentId)
    return result
  }).catch(($, e, next) => {
    fellBack('an edit went unjudged: ' + oneLine(next.error.message ?? next.error.kind))
    return next(e)
  })

  on('turn.complete', { reason: 'answer' }, async ($, e, next) => {
    judging.repeats.tick()
    if (e.answer.trim() !== '') judgeLater($, judging, { kind: 'reply', text: e.answer }, e.agentId)
    return next(e)
  }).catch(($, e, next) => {
    fellBack('a reply went unjudged: ' + oneLine(next.error.message ?? next.error.kind))
    return next(e)
  })

  on('classic.SessionStart', { source: /^(?:startup|resume|clear)$/ }, async ($, e, next) => {
    judging.repeats.reset()
    return next(e)
  }).catch(($, e, next) => next(e))
}

/** Judges one output after its hook returned. It never rejects: a fault leaves a receipt. */
async function judgeLater($: EngineInterface, judging: Judging, finished: Finished, agentId: string | undefined): Promise<void> {
  try {
    const set = await loadRules($, judging.rules)
    const rules = judgedRules(set.rules)
    if (rules.length === 0) return
    const unreached = unseen(rules)
    if (unreached > 0) judging.fellBack(unreached + ' judged ' + (unreached === 1 ? 'rule reads' : 'rules read') + ' only reasoning or tools other than Edit, Write and NotebookEdit, which Judged rules does not see')
    const agent = agentId === undefined ? null : await agentType($, agentId)
    // The pack's own model call agent answers for Decision memory or /omfg: its reply is no one's work to judge.
    if (agent !== null && CALL_AGENTS.test(agent)) return
    const subject = subjectOf(finished, agent)
    const output: Output = { content: finished.text, subject, target: await targetOf($, finished, agent ?? 'main') }
    const asked = candidates(rules, output, judging.repeats)
    if (asked.length === 0) return
    let content: string
    try {
      // Masked before it is cut, so no cut leaves part of a secret, as review() does.
      content = capped(judging.judge.outbound.redact(output.content))
    } catch (error) {
      await skip($, judging, subject, 'the text could not be masked: ' + oneLine(error))
      return
    }
    const answer = await ask($, judging.judge, { output: subject, content }, questionsOf(asked))
    switch (answer.kind) {
      case 'unavailable':
        await skip($, judging, subject, answer.reason)
        return
      case 'answered': {
        const hits = judging.repeats.claim(hitsOf(asked, answer.answers, judging.threshold))
        if (hits.length === 0) return
        const root = await $.session.root()
        await modelRow($, warningOf(hits, subject, (rule) => pathsOf(rule.path, root).at(-1) ?? rule.path), agentId, judging.fellBack)
        await noticeRow($, noticeOf(hits, subject), judging.fellBack)
        return
      }
      default: {
        const unknown: never = answer
        return unknown
      }
    }
  } catch (error) {
    judging.fellBack('a judgment failed: ' + oneLine(error))
  }
}

/** An output that went unjudged: a receipt each time, and a notice the first time this load meets the cause. */
async function skip($: EngineInterface, judging: Judging, subject: string, cause: string): Promise<void> {
  judging.fellBack(notice(cause))
  if (judging.shown.has(cause)) return
  judging.shown.add(cause)
  await noticeRow($, skipOf(subject, cause), judging.fellBack)
}

/** The agent's type, as rule agent globs name it; "subagent" when the session no longer lists it. */
async function agentType($: EngineInterface, agentId: string): Promise<string> {
  const agents = await $.agent.list()
  return agents.find((agent) => agent.id === agentId)?.type ?? 'subagent'
}

async function targetOf($: EngineInterface, finished: Finished, agent: string): Promise<Target> {
  switch (finished.kind) {
    case 'reply':
      return { source: 'text', agent }
    case 'edit':
      return { source: 'tool', tool: finished.tool, paths: pathsOf(finished.path, await $.session.root()), agent }
    default: {
      const unknown: never = finished
      return unknown
    }
  }
}

/** A notice row the person sees and the model never reads. Named, since the terminal draws a named row and leaves an unnamed system row out. */
async function noticeRow($: EngineInterface, text: string, fellBack: (note: string) => void): Promise<void> {
  const stored = await $.session.append({ message: { type: 'system', name: 'cc-modpack.judgedrule', content: [{ type: 'text', text }] } }).catch((error: unknown) => ({ deny: oneLine(error) }))
  if (stored.deny !== undefined) fellBack('a judged-rule notice was not shown: ' + stored.deny)
}

/** A row the model reads with its loop's next request: on `agentId`'s loop while it runs, else on main. */
async function modelRow($: EngineInterface, text: string, agentId: string | undefined, fellBack: (note: string) => void): Promise<void> {
  if (agentId !== undefined) {
    const stored = await $.session.append({ message: { type: 'user', content: [{ type: 'text', text }] }, agentId }).catch((error: unknown) => ({ deny: oneLine(error) }))
    if (stored.deny === undefined) return
  }
  const stored = await $.session.append({ message: { type: 'user', content: [{ type: 'text', text }] } }).catch((error: unknown) => ({ deny: oneLine(error) }))
  if (stored.deny !== undefined) fellBack('a judged-rule warning did not reach the model: ' + stored.deny)
}
