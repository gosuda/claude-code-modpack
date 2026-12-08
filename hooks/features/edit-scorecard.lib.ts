// The reflector's write route, and the cards Edit scorecard and Plan
// scorecard show: what an edit changed, the changes of a turn, and how a
// verdict reads.
//
// A modified port of dstack-reflector (Apache License 2.0, Copyright 2025
// cognitive-glitch), scripts/codex-reflector.py at commit ec7e529:
// _change_text, respond_code_review and respond_plan_review. Changed from
// the source: rewritten in this pack's strict TypeScript; a NotebookEdit
// reads as an Edit of its cell, not as its arguments in JSON; an empty Write
// is not reviewed; the cards name the feature, not the reflector; a turn's
// changes are kept per file for the turn-end cadence, which the source does
// not have.

import type { ReviewResult } from '../core/judge'
import { FAIL_AT, notice, PASS_BELOW, scoreText, VERDICT_WORDS, type Verdict } from '../core/judge.lib'
import { isInside, lexicalJoin } from './diagrams.lib'

/** The tools whose calls change a file. */
export const EDIT_TOOLS: readonly ['Edit', 'Write', 'NotebookEdit'] = ['Edit', 'Write', 'NotebookEdit']

/** How long a review may hold its call, at most: then the card comes later, as a row. */
export const HOLD_MS = 8_000
/** What a hold leaves of the hook's own budget, which a clock wait spends (HookBudget). */
export const BUDGET_MARGIN_MS = 1_000

/** An edit call as the model wrote it: the arguments the write route reads. */
export type EditCall =
  | { readonly tool: 'Edit'; readonly file_path: string; readonly old_string: string; readonly new_string: string }
  | { readonly tool: 'Write'; readonly file_path: string; readonly content: string }
  | { readonly tool: 'NotebookEdit'; readonly notebook_path: string; readonly new_source: string; readonly edit_mode?: string }

/** What one edit changed: the file, and the text the judge reads. `isWhole` when the text is the whole file. */
export type Change = { readonly file: string; readonly text: string; readonly isWhole: boolean }

const oldNew = (old: string, fresh: string): string => `--- old ---\n${old}\n--- new ---\n${fresh}`

/**
 * The change a call asks for, as the write route reads it, before it runs:
 * a Write's content, an Edit's old and new text, a NotebookEdit's new cell.
 * Null when there is nothing to review: an empty Write, or a cell deletion.
 */
export function changeOf(call: EditCall): Change | null {
  switch (call.tool) {
    case 'Write':
      return call.content === '' ? null : { file: call.file_path, text: call.content, isWhole: true }
    case 'Edit':
      return { file: call.file_path, text: oldNew(call.old_string, call.new_string), isWhole: false }
    case 'NotebookEdit':
      return call.edit_mode === 'delete' || call.new_source === '' ? null : { file: call.notebook_path, text: call.new_source, isWhole: false }
    default: {
      const unknown: never = call
      return unknown
    }
  }
}

/**
 * Claude Code's own folder: CLAUDE_CONFIG_DIR when it is set, else ~/.claude,
 * with "." and ".." folded. Null when the one that applies is not an
 * absolute path, so no file counts as Claude Code's.
 */
export function configFolder(configDir: string | undefined, home: string | undefined): string | null {
  if (configDir !== undefined && configDir !== '') return configDir.startsWith('/') ? lexicalJoin('/', configDir.split('/')) : null
  return home !== undefined && home.startsWith('/') ? lexicalJoin('/', [...home.split('/'), '.claude']) : null
}

// The folders of Claude Code's own bookkeeping under its folder: transcripts and auto-memory, and plans.
const BOOKKEEPING: readonly string[] = ['projects', 'plans']

/**
 * Whether an edit's file is Claude Code's own bookkeeping: a transcript or
 * memory file under its folder's projects/, or a plan under plans/, which
 * goes to Plan scorecard instead, so it is judged once. Any other file in the
 * folder can be the person's work (settings, agents, skills), so it is
 * reviewed. Read by spelling with "." and ".." folded, so a path that climbs
 * out, or a folder whose name only starts the same, is the person's.
 */
export function isClaudeFile(file: string, folder: string | null): boolean {
  if (folder === null || !file.startsWith('/')) return false
  const path = lexicalJoin('/', file.split('/'))
  return BOOKKEEPING.some((name) => isInside(path, lexicalJoin(folder, [name])))
}

/** The most refused calls kept for a retry; the oldest goes first. */
export const MAX_OVERRIDES = 64

// What a tool.call carries beside the call's own arguments, and differs from one call to the next.
const PER_CALL: ReadonlySet<string> = new Set(['tool_use_id', 'requestMeta'])

/** A call's identity for Overrides: the tool, every argument and the agent, keys sorted, never the call's own id. */
export function callKey(call: Readonly<Record<string, unknown>>): string {
  return JSON.stringify(Object.keys(call).filter((key) => !PER_CALL.has(key)).sort().map((key) => [key, call[key]]))
}

/**
 * The calls an ERROR refused, by callKey. The same call made again goes
 * through once, unreviewed: the model read the card and chose to keep it.
 * Any other call, even one writing the same text, is reviewed.
 */
export class Overrides {
  readonly #keys = new Set<string>()

  add(key: string): void {
    this.#keys.add(key)
    const oldest = this.#keys.values().next()
    if (this.#keys.size > MAX_OVERRIDES && oldest.done !== true) this.#keys.delete(oldest.value)
  }

  /** Whether the call was refused before; a true answer uses up the retry. */
  take(key: string): boolean {
    return this.#keys.delete(key)
  }
}

/** One file's changes in a turn: their texts joined in order, and how many edits made them. */
export type TurnFile = { readonly file: string; readonly text: string; readonly edits: number }

type Kept = { texts: string[]; edits: number }

/**
 * The changes each loop made since its turn began, per file in the order
 * first changed. A whole file (a Write) stands in for the changes before it.
 * The main loop's key is undefined.
 */
export class TurnChanges {
  readonly #loops = new Map<string | undefined, Map<string, Kept>>()

  add(agentId: string | undefined, change: Change): void {
    const files = this.#loops.get(agentId) ?? new Map<string, Kept>()
    this.#loops.set(agentId, files)
    const kept = files.get(change.file)
    if (kept === undefined) files.set(change.file, { texts: [change.text], edits: 1 })
    else {
      if (change.isWhole) kept.texts = []
      kept.texts.push(change.text)
      kept.edits += 1
    }
  }

  /** The loop's changes, one entry per file, which it then forgets. */
  take(agentId: string | undefined): readonly TurnFile[] {
    const files = this.#loops.get(agentId)
    this.#loops.delete(agentId)
    return [...(files ?? [])].map(([file, kept]) => ({ file, text: kept.texts.join('\n'), edits: kept.edits }))
  }
}

/** The verdict marks: text symbols, never emoji, one cell wide in any terminal. */
export const MARKS: { readonly [V in Verdict]: string } = {
  FAIL: '\u{2717} ' + VERDICT_WORDS.FAIL,
  UNCERTAIN: '! ' + VERDICT_WORDS.UNCERTAIN,
  PASS: '\u{2713} ' + VERDICT_WORDS.PASS,
}

const SOURCE = 'From the cc-modpack judge, not the user.'
const SCALE = `@ is the highest P(defect): ${VERDICT_WORDS.FAIL} from ${FAIL_AT.toFixed(2)}, ${VERDICT_WORDS.PASS} below ${PASS_BELOW.toFixed(2)}.`

/** The last line of a card the model reads: where it came from, how to read its score, and what to do. */
export const ADVICE: { readonly [V in Exclude<Verdict, 'PASS'> | 'REFUSED']: string } = {
  REFUSED: `${SOURCE} ${SCALE} The edit was refused and not made. Fix each material defect above and edit again; if the judge is wrong, repeat the same edit unchanged and say in one line why.`,
  FAIL: `${SOURCE} ${SCALE} Fix each material defect above before going on, or say in one line why the judge is wrong.`,
  UNCERTAIN: `${SOURCE} ${SCALE} Advisory: check each concern above, fix the real ones, and go on.`,
}

/** A judged review, as card reads it. */
export type Scored = Omit<Extract<ReviewResult, { readonly kind: 'scorecard' }>, 'kind'>

/** How a card came: with its call, refusing its call, after its call returned, or at the end of a turn over its edits. */
export type When = { readonly kind: 'in-time' } | { readonly kind: 'refused' } | { readonly kind: 'late' } | { readonly kind: 'turn-end'; readonly edits: number }

/** What a card names: the feature, what it reviewed ('' for nothing named), and how it came. */
export type Label = { readonly feature: 'Edit scorecard' | 'Plan scorecard'; readonly target: string; readonly when: When }

function whenText(of: When): string | null {
  switch (of.kind) {
    case 'in-time':
      return null
    case 'refused':
      return '(edit refused)'
    case 'late':
      return '(arrived late)'
    case 'turn-end':
      return `(turn end, ${of.edits} ${of.edits === 1 ? 'edit' : 'edits'})`
    default: {
      const unknown: never = of
      return unknown
    }
  }
}

function head(label: Label, mark: string | null): string {
  const parts = [label.feature, mark, label.target === '' ? null : `[${label.target}]`, whenText(label.when)]
  return parts.filter((part) => part !== null).join(' ')
}

/** A verdict's card: its head line with the score, the scorecard, and on an ERROR or a WARN the advice the model reads. */
export function card(label: Label, { verdict, risk, scorecard }: Scored): string {
  const shown = `${head(label, MARKS[verdict] + ' ' + scoreText(risk))}:\n${scorecard}`
  if (verdict === 'PASS') return shown
  return shown + '\n' + ADVICE[label.when.kind === 'refused' ? 'REFUSED' : verdict]
}

/** The line a review the judge did not give shows. */
export function skipLine(label: Label, reason: string): string {
  return `${head(label, null)}: ${notice(reason)}`
}

/** Whether the model reads the card: on an ERROR or a WARN, as the reflector adds context only then. */
export function isAdvice(verdict: Verdict): boolean {
  return verdict !== 'PASS'
}

/** How long a hook with `remainingMs` of its budget left may hold a review. */
export function holdMs(remainingMs: number): number {
  return Math.max(0, Math.min(HOLD_MS, remainingMs - BUDGET_MARGIN_MS))
}
