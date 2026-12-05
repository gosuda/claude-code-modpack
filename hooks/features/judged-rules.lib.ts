// Judged rules' pure part: which question rules to ask of one finished
// output, the questions sent and how the answers read, when a rule may warn
// again, and the warning texts.
//
// Ported from @oh-my-pi/pi-coding-agent 19.4.3 (MIT, commit cadb3e7):
// src/export/ttsr.ts (judgeRules, JUDGED_RULE_THRESHOLD,
// JUDGED_CONTENT_MAX_TOKENS, TtsrManager.judgedCandidates and claim, the
// repeat gate) and src/prompts/system/ttsr-warning.md. Changed from the
// source: the threshold is a setting; the content cap counts UTF-8 bytes,
// since the pack has no Jev tokenizer; an edit is read as the text it
// writes, and a reply as the turn's answer; the warning says first that the
// rule is the user's own and names its file, since Claude Code 2.1.337 heads
// a plugin's row with "Note from the cc-modpack plugin, not from the user:".
// With the earlier wording, haiku ignored the rule as not from the user in 3
// of 4 runs; with this one it took the rule as the user's in 4 of 4.

import { chunkText, type Answers, type NoulQuestion, type Questions } from '../core/judge.lib'
import { applies, type Rule, type Target } from '../core/rules.lib'
import type { EditCall } from './edit-scorecard.lib'

/**
 * The most content one judgment sends. omp caps it at 32,000 Jev tokens,
 * below the judge's limit of about 33,000 per question. A token spans at
 * least one UTF-8 byte, so 32,000 bytes hold that cap without a tokenizer,
 * though they carry less text than omp sends.
 */
export const CONTENT_MAX_BYTES = 32_000
/** Finished turns a rule waits before it may warn again under repeatMode after-gap: omp's ttsr.repeatGap default. */
export const REPEAT_GAP = 10

/** A rule with a question. */
export type JudgedRule = Rule & { readonly kind: 'judged' }

/**
 * One finished output: the text judged, how a warning names it, and what
 * rules read it by (core/rules.lib.ts applies).
 */
export type Output = { readonly content: string; readonly subject: string; readonly target: Target }

/** One rule the judge said yes to, with the probability it gave. */
export type Hit = { readonly rule: JudgedRule; readonly yes: number }

export function judgedRules(rules: readonly Rule[]): readonly JudgedRule[] {
  return rules.filter((rule): rule is JudgedRule => rule.kind === 'judged')
}

/** The content's first part within CONTENT_MAX_BYTES, cut as the judge's chunks are (chunkText). */
export function capped(content: string): string {
  // A code unit is at least one byte, so the first part lies in this slice.
  return chunkText(content.slice(0, CONTENT_MAX_BYTES + 1), CONTENT_MAX_BYTES)[0] ?? ''
}

/**
 * What an edit writes, as rules read it: a Write's content, an Edit's new
 * text, a NotebookEdit's new cell. Null when it writes no text: a deletion.
 */
export function written(call: EditCall): { readonly path: string; readonly text: string } | null {
  switch (call.tool) {
    case 'Write':
      return call.content === '' ? null : { path: call.file_path, text: call.content }
    case 'Edit':
      return call.new_string === '' ? null : { path: call.file_path, text: call.new_string }
    case 'NotebookEdit':
      return call.edit_mode === 'delete' || call.new_source === '' ? null : { path: call.notebook_path, text: call.new_source }
    default: {
      const unknown: never = call
      return unknown
    }
  }
}

/** A path as given, and project-relative when it is an absolute path under the root, so "src/**" can match. */
export function pathsOf(path: string, root: string): readonly string[] {
  const base = root.replace(/\/+$/, '') + '/'
  return path.startsWith(base) && path.length > base.length ? [path, path.slice(base.length)] : [path]
}

/** How many of the rules no output Judged rules sees can reach: rules read only in reasoning, or only in tools other than the edit tools. */
export function unseen(rules: readonly JudgedRule[]): number {
  const edits = ['edit', 'write', 'notebookedit']
  return rules.filter((rule) => {
    const reply = rule.pathGlobs.length === 0 && rule.where.text
    const edit = rule.where.anyTool || rule.where.tools.some((scope) => scope.tool === null || edits.includes(scope.tool))
    return !reply && !edit
  }).length
}

/**
 * When each rule last warned, counted in finished turns. A rule may warn
 * again by its repeatMode: never under once (omp's default, also for a rule
 * that names none), after REPEAT_GAP turns under after-gap, after one under
 * always.
 */
export class Repeats {
  #turn = 0
  readonly #warnedAt = new Map<string, number>()

  /** Counts a finished turn. */
  tick(): void {
    this.#turn += 1
  }

  /** Forgets every warning, for a new conversation. */
  reset(): void {
    this.#warnedAt.clear()
  }

  /** Whether the rule may warn now. */
  allows(rule: Rule): boolean {
    const at = this.#warnedAt.get(rule.name)
    if (at === undefined) return true
    const mode = rule.repeatMode ?? 'once'
    switch (mode) {
      case 'once':
        return false
      case 'after-gap':
        return this.#turn - at >= REPEAT_GAP
      case 'always':
        return this.#turn - at >= 1
      default: {
        const unknown: never = mode
        return unknown
      }
    }
  }

  /** The hits whose rule may warn now, each rule then marked as warned, so two verdicts that arrive together warn once. */
  claim(hits: readonly Hit[]): readonly Hit[] {
    const claimed: Hit[] = []
    for (const hit of hits) {
      if (!this.allows(hit.rule)) continue
      this.#warnedAt.set(hit.rule.name, this.#turn)
      claimed.push(hit)
    }
    return claimed
  }
}

/**
 * The rules to ask of the output: each may warn now, reads this output
 * (applies), and has no condition or a condition that matches the content,
 * which then filters what is asked, as in omp.
 */
export function candidates(rules: readonly JudgedRule[], output: Output, repeats: Repeats): readonly JudgedRule[] {
  return rules.filter(
    (rule) => repeats.allows(rule) && applies(rule, output.target) && (rule.patterns.length === 0 || rule.patterns.some((pattern) => pattern.test(output.content))),
  )
}

/** Ids for the wire: q0, q1, ..., never a rule's name, since the judge client sends ids unmasked. */
const idOf = (index: number): string => 'q' + index

/** One yes/no question per rule, in order. */
export function questionsOf(rules: readonly JudgedRule[]): Questions {
  const questions: { [id: string]: NoulQuestion } = {}
  for (const [index, rule] of rules.entries()) questions[idOf(index)] = { type: 'noul', instructions: rule.question }
  return questions
}

/** The rules whose yes probability reaches the threshold. */
export function hitsOf(rules: readonly JudgedRule[], answers: Answers, threshold: number): readonly Hit[] {
  const hits: Hit[] = []
  for (const [index, rule] of rules.entries()) {
    const answer = answers[idOf(index)]
    if (answer?.type === 'noul' && answer.noul >= threshold) hits.push({ rule, yes: answer.noul })
  }
  return hits
}

/** How a subject names the output: "reply", or "`Edit` call on `src/a.ts`", and the agent type for a subagent's. */
export function subjectOf(output: { readonly kind: 'reply' } | { readonly kind: 'edit'; readonly tool: string; readonly path: string }, agent: string | null): string {
  const base = output.kind === 'reply' ? 'reply' : '`' + output.tool + '` call on `' + output.path + '`'
  return agent === null ? base : base + ' (agent ' + agent + ')'
}

/** What the model reads: each flagged rule's warning, then its text. `file` names the rule file. */
export function warningOf(hits: readonly Hit[], subject: string, file: (rule: JudgedRule) => string): string {
  return hits
    .map(
      ({ rule }) =>
        'Judged rules: the plugin sends this note, but the rule in it is the user\'s own, from their rule file ' + file(rule) + ' (rule "' + rule.name + '"). ' +
        'The plugin\'s rule judge found that your ' + subject + ' likely breaks it. It was not stopped, so it already took effect. ' +
        'You can read ' + file(rule) + ' to confirm the rule. If your output breaks it, fix that now; if it does not, go on.\n\n' +
        'The rule, as ' + file(rule) + ' holds it:\n\n' +
        rule.body,
    )
    .join('\n\n')
}

/** What the person reads: the rules flagged and the judge's yes probabilities. */
export function noticeOf(hits: readonly Hit[], subject: string): string {
  return 'Judged rules flagged Claude\'s ' + subject + ': ' + hits.map((hit) => hit.rule.name + ' (' + hit.yes.toFixed(2) + ')').join(', ') + '.'
}

/** What the person reads when an output went unjudged. */
export function skipOf(subject: string, cause: string): string {
  return 'Judged rules did not judge Claude\'s ' + subject + ': ' + cause + '.'
}
