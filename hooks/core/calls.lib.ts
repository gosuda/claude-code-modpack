// How a feature's model call is made, apart from the engine: whether the
// session's attribution line is off, the prompt a call's agent gets, and
// what a reply or a report comes to.

import type { ModelCompleteResult } from 'claude-code'

/** What one call comes to: the reply's text, or why there is none. */
export type CallResult = { readonly kind: 'text'; readonly text: string } | { readonly kind: 'failed'; readonly reason: string }

/** A call agent's report, as agent.report gives it. */
export type Report = { readonly status: 'completed' | 'failed' | 'stopped'; readonly text: string }

/**
 * Whether CLAUDE_CODE_ATTRIBUTION_HEADER turns the billing line off, read as
 * Claude Code 2.1.337 reads it: "0", "false", "no" or "off", trimmed, in any case.
 */
export function attributionOff(value: string | undefined): boolean {
  return value !== undefined && ['0', 'false', 'no', 'off'].includes(value.trim().toLowerCase())
}

/**
 * The prompt a call's agent gets: the call's system text as instructions,
 * then its prompt, then the reply's shape when the call names a schema. An
 * agent takes no structured output, so the schema is said in words; each
 * feature's reader already takes JSON with prose around it.
 */
export function agentPrompt(call: { readonly system?: string; readonly prompt: string; readonly schema?: Readonly<Record<string, unknown>> }): string {
  const parts: string[] = []
  if (call.system !== undefined && call.system !== '') parts.push('<instructions>\n' + call.system + '\n</instructions>')
  parts.push(call.prompt)
  if (call.schema !== undefined) parts.push('Reply with one JSON object that matches this JSON schema, and nothing else:\n' + JSON.stringify(call.schema))
  return parts.join('\n\n')
}

/** What a $.model.complete result comes to. */
export function completed(reply: ModelCompleteResult): CallResult {
  if (reply.isAnswered) return { kind: 'text', text: reply.text }
  switch (reply.reason) {
    case 'api-error':
      return { kind: 'failed', reason: 'the model call failed (' + reply.error + (reply.status === null ? '' : ', HTTP ' + reply.status) + ')' }
    case 'empty-reply':
      return { kind: 'failed', reason: 'the model gave no text' }
    case 'aborted':
      return { kind: 'failed', reason: 'the model call ran out of time' }
    default: {
      const unknown: never = reply
      return unknown
    }
  }
}

/** What a call agent's report comes to. */
export function reported(report: Report): CallResult {
  switch (report.status) {
    case 'completed':
      return report.text.trim() === '' ? { kind: 'failed', reason: 'the model gave no text' } : { kind: 'text', text: report.text }
    case 'failed':
    case 'stopped':
      return { kind: 'failed', reason: 'the model call agent ' + report.status + ' before it answered' }
    default: {
      const unknown: never = report.status
      return unknown
    }
  }
}
