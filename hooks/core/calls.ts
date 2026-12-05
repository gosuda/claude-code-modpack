// One model call for a feature, made the way this session allows.
//
// Claude Code 2.1.337 sends $.model.complete and $.model.stream on its
// side-query lane. While CLAUDE_CODE_ATTRIBUTION_HEADER turns the billing line
// off, the API refuses that lane with HTTP 429, and agents still answer
// (docs/spikes.md, "CLAUDE_CODE_ATTRIBUTION_HEADER off refuses plugin model
// calls"). Then each call runs as a background
// agent of the pack's own type for its model, registered at the first call
// that names the model, because a spawn takes only an alias and a type takes
// any model id. The type gets none of the session's tools (interactively
// Claude Code adds SubagentHandback, which hands the reply back, and advisor)
// and one turn. The model is never offered it, and its report, which carries
// the whole reply, is taken here, so it never reaches the main conversation.

import type { EngineInterface, ModelCompleteRequest, ModelEffort, On } from 'claude-code'
import { agentPrompt, attributionOff, completed, reported, type CallResult, type Report } from './calls.lib'
import { PLUGIN } from './features'
import { oneLine } from './receipts'

const NAME = 'model-call-'
/** The agent types calls run as while the attribution line is off: one per model, numbered in the order first used. */
export const CALL_AGENTS: RegExp = new RegExp('^' + PLUGIN + ':' + NAME + '\\d+$')
const CONSUMED = "the pack reads its model call's reply itself"
const DESCRIPTION = 'Answers one model call for a ' + PLUGIN + ' feature. Only the pack starts it.'
const PROMPT = [
  'You carry out one request from the ' + PLUGIN + ' plugin for Claude Code.',
  'You have no tools. Follow the instructions in the request exactly, and reply with only what they ask for: no preamble and no closing remarks.',
].join('\n')

/** The parts of `$` a call uses. The engine's `$` is one. */
export type Host = {
  readonly env: Pick<EngineInterface['env'], 'get'>
  readonly model: Pick<EngineInterface['model'], 'complete'>
  readonly agent: Pick<EngineInterface['agent'], 'register' | 'spawn'>
  readonly clock: Pick<EngineInterface['clock'], 'sleep'>
}

/**
 * One call: what $.model.complete takes, and what its agent shows as when it
 * runs as one. An agent takes no effort or token cap per call, so a call that
 * runs as an agent drops them.
 */
export type CallRequest = {
  readonly model: string
  readonly system?: string
  readonly prompt: string
  readonly schema?: Record<string, unknown>
  readonly maxTokens?: number
  readonly effort?: ModelEffort
  readonly timeoutMs: number
  readonly description: string
}

/** A model's call agent type, or why there is none. */
export type CallType = { readonly kind: 'type'; readonly agent: string } | { readonly kind: 'failed'; readonly reason: string }

/** This load's model calls: whether they go as agents, read at the first call; each model's agent type; and the agents whose reply is awaited. */
export class ModelCalls {
  asAgents: Promise<boolean> | null = null
  readonly #types = new Map<string, Promise<CallType>>()
  readonly #waiting = new Map<string, (report: Report) => void>()

  /** The model's agent type, registered once per load; null before the first call that names the model. */
  typeOf(model: string): Promise<CallType> | null {
    return this.#types.get(model) ?? null
  }

  /** Keeps the model's agent type, once it is being registered. */
  keepType(model: string, type: Promise<CallType>): Promise<CallType> {
    this.#types.set(model, type)
    return type
  }

  /** How many models have a type so far: the next type's number is one more. */
  get typeCount(): number {
    return this.#types.size
  }

  /** The report of the agent, when it comes. */
  wait(agentId: string): Promise<Report> {
    return new Promise((resolve) => {
      this.#waiting.set(agentId, resolve)
    })
  }

  /** Hands a report to its waiting call; a report no call waits for is dropped. */
  deliver(agentId: string, report: Report): void {
    const resolve = this.#waiting.get(agentId)
    if (resolve === undefined) return
    this.#waiting.delete(agentId)
    resolve(report)
  }

  /** Stops waiting for an agent: its report, if it comes, is dropped. */
  forget(agentId: string): void {
    this.#waiting.delete(agentId)
  }
}

/** Hides the call agent from the model, and takes each of its reports, so none reaches the main conversation. */
export function installModelCalls(on: On, calls: ModelCalls): void {
  on('agent.offer', { agent: CALL_AGENTS }, () => ({ isOffered: false })).catch(() => ({ isOffered: false }))
  on('agent.report', { subagentType: CALL_AGENTS }, async ($, e) => {
    calls.deliver(e.agentId, { status: e.status, text: e.text })
    return { consumed: CONSUMED }
  }).catch(() => ({ consumed: CONSUMED }))
}

/** One model call, through this load's lane. It never rejects. */
export async function callModel($: Host, calls: ModelCalls, request: CallRequest): Promise<CallResult> {
  try {
    calls.asAgents ??= billingLineOff($)
    if (!(await calls.asAgents)) return completed(await $.model.complete(directRequest(request)))
    const type = await (calls.typeOf(request.model) ?? calls.keepType(request.model, registerType($, request.model, calls.typeCount + 1)))
    if (type.kind === 'failed') return { kind: 'failed', reason: type.reason }
    return await viaAgent($, calls, type.agent, request)
  } catch (error) {
    return { kind: 'failed', reason: 'the model call failed: ' + oneLine(error) }
  }
}

/** Whether this session's attribution line is off, so calls go as agents. */
async function billingLineOff($: Host): Promise<boolean> {
  return attributionOff(await $.env.get('CLAUDE_CODE_ATTRIBUTION_HEADER'))
}

/** Registers the call agent type for one model, numbered n. */
async function registerType($: Host, model: string, n: number): Promise<CallType> {
  const expected = PLUGIN + ':' + NAME + n
  try {
    const { agent } = await $.agent.register({ name: NAME + n, description: DESCRIPTION, prompt: PROMPT, tools: [], omitClaudeMd: true, maxTurns: 1, model })
    return agent === expected ? { kind: 'type', agent } : { kind: 'failed', reason: 'the model call agent registered as ' + agent + ', not ' + expected }
  } catch (error) {
    return { kind: 'failed', reason: 'the model call agent for ' + model + ' could not be registered: ' + oneLine(error) }
  }
}

function directRequest(request: CallRequest): ModelCompleteRequest {
  const { model, system, prompt, schema, maxTokens, effort, timeoutMs } = request
  return {
    model,
    prompt,
    timeoutMs,
    ...(system === undefined ? {} : { system }),
    ...(schema === undefined ? {} : { schema }),
    ...(maxTokens === undefined ? {} : { maxTokens }),
    ...(effort === undefined ? {} : { effort }),
  }
}

/**
 * Starts the call agent, whose type names the model, and waits for its
 * report, at most the call's time. An agent cannot be stopped from here:
 * past the time it runs on, and its report is dropped when it comes.
 */
async function viaAgent($: Host, calls: ModelCalls, agent: string, request: CallRequest): Promise<CallResult> {
  const started = await $.agent.spawn({ subagentType: agent, prompt: agentPrompt(request), description: request.description })
  if (started.deny !== undefined) return { kind: 'failed', reason: 'the model call agent could not start: ' + oneLine(started.deny) }
  const { agentId } = started
  if (agentId === undefined) return { kind: 'failed', reason: 'the model call agent started with no id, so its reply cannot be read' }
  const stop = new AbortController()
  const timeUp = $.clock.sleep(request.timeoutMs, { signal: stop.signal }).then(
    () => null,
    () => null,
  )
  const report = await Promise.race([calls.wait(agentId), timeUp])
  stop.abort()
  if (report !== null) return reported(report)
  calls.forget(agentId)
  return { kind: 'failed', reason: 'the model call ran out of time' }
}
