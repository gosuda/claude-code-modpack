import * as v from '../vendor/valibot/index.mjs'
import { PLUGIN } from '../core/features'
import type { ReviewResult } from '../core/judge'
import { notice } from '../core/judge.lib'

// The Stop gate's pure part: what a Stop event asks for, the transcript text
// a review falls back to, and what each review result does.
//
// Ported from dstack-reflector (Apache License 2.0, Copyright 2025
// cognitive-glitch) at commit ec7e529: respond_stop in
// scripts/codex-reflector.py, and renderTranscript and stopReviewDecision in
// omp/codex-reflector.ts. Changed from the source: the transcript is the
// session's own rows, so no path from the payload is read; the block text and
// the toasts name the Stop gate; a review that is skipped also leaves a
// /modpack receipt.

// The fields the gate reads. Other fields pass unread.
const StopPayload = v.looseObject({
  stop_hook_active: v.boolean(),
  last_assistant_message: v.optional(v.string()),
})

/** What a Stop event asks of the gate. */
export type StopRead =
  /** A Stop hook already blocked this stop chain, so the stop settles unreviewed. */
  | { readonly kind: 'settle' }
  /** The last assistant message has text: review it. */
  | { readonly kind: 'review'; readonly text: string }
  /** The last assistant message has no text: review the transcript. */
  | { readonly kind: 'transcript' }
  /** The payload does not have the shape of a Stop event. */
  | { readonly kind: 'malformed' }

/** Reads a classic.Stop payload; one of another shape reads as malformed. */
export function readStop(payload: unknown): StopRead {
  const parsed = v.safeParse(StopPayload, payload)
  if (!parsed.success) return { kind: 'malformed' }
  if (parsed.output.stop_hook_active) return { kind: 'settle' }
  const text = parsed.output.last_assistant_message ?? ''
  return text.trim() === '' ? { kind: 'transcript' } : { kind: 'review', text }
}

/** One transcript row, as `$.session.messages()` gives it. */
export type Row = { readonly role: string; readonly text: string }

/** The rows as review text: "[role] text" for each row with text, a blank line between rows. */
export function renderTranscript(rows: readonly Row[]): string {
  return rows
    .filter((row) => row.text.trim() !== '')
    .map((row) => `[${row.role}] ${row.text}`)
    .join('\n\n')
}

/** Lets the stop settle unreviewed, and leaves the receipt in /modpack. */
export type Skip = { readonly kind: 'skip'; readonly receipt: string; readonly toast: string }

/** What the gate does with a review result. Each outcome shows its toast. */
export type Outcome =
  /** Blocks the stop: the reason goes to Claude, which goes on with it. */
  | { readonly kind: 'block'; readonly reason: string; readonly toast: string }
  /** Lets the stop settle. */
  | { readonly kind: 'settle'; readonly toast: string }
  | Skip

/** The one notice of a review that did not run or gave no verdict: "review skipped: <cause>". */
export function skipOf(cause: string): Skip {
  return { kind: 'skip', receipt: notice(cause), toast: `${PLUGIN}: Stop gate ${notice(cause)}.` }
}

/**
 * Only a FAIL blocks. review() derives it from the worst defect probability
 * at BLOCK_AT (0.9) for the stop route. A PASS or an UNCERTAIN settles, and a
 * skipped review never blocks. The texts carry only the verdict, the scorecard
 * or the skip cause, never subject text.
 */
export function outcomeOf(result: ReviewResult): Outcome {
  switch (result.kind) {
    case 'scorecard':
      return result.verdict === 'FAIL'
        ? { kind: 'block', reason: 'Stop gate review FAIL:\n' + result.scorecard, toast: `${PLUGIN}: Stop gate review FAIL. Claude goes on with the scorecard.` }
        : { kind: 'settle', toast: `${PLUGIN}: Stop gate review ${result.verdict}.` }
    case 'skipped':
      return skipOf(result.reason)
    default: {
      const unknown: never = result
      return unknown
    }
  }
}
