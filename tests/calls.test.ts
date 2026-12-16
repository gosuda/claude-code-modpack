import type { AgentSpawnArgs, ModelCompleteRequest, ModelCompleteResult } from 'claude-code'
import { expect, test } from 'claude-code/testing'
import { CALL_AGENTS, callModel, ModelCalls, type CallRequest, type Host } from '../hooks/core/calls'
import { agentPrompt, attributionOff, completed, reported } from '../hooks/core/calls.lib'

const USAGE = { input_tokens: 1, output_tokens: 1, cache_read_input_tokens: 0, cache_creation_input_tokens: 0 }
const REQUEST: CallRequest = {
  model: 'haiku',
  system: 'Answer in one word.',
  prompt: 'Is the sky blue?',
  schema: { type: 'object', properties: { answer: { type: 'string' } }, required: ['answer'] },
  maxTokens: 64,
  effort: 'low',
  timeoutMs: 5_000,
  description: 'Test: one call',
}

type Fake = {
  readonly host: Host
  readonly completes: ModelCompleteRequest[]
  readonly registered: unknown[]
  readonly spawns: AgentSpawnArgs[]
  /** Ends every sleep that is running: the call's time is up. */
  readonly timeUp: () => void
}

/** The engine's `$` as a call sees it: an environment, a model, agents that start as told, and a clock that sleeps until timeUp. */
function fake(
  env: Readonly<Record<string, string>>,
  options: { readonly reply?: ModelCompleteResult; readonly registers?: 'as asked' | 'elsewhere' | 'throws'; readonly spawn?: 'starts' | 'denied' | 'no id' } = {},
): Fake {
  const sleeping: (() => void)[] = []
  const seen = { completes: [] as ModelCompleteRequest[], registered: [] as unknown[], spawns: [] as AgentSpawnArgs[] }
  const host: Host = {
    env: { get: async (name) => env[name] },
    model: {
      complete: async (request) => {
        seen.completes.push(request)
        return options.reply ?? { isAnswered: true, text: 'Yes', usage: USAGE, model: 'claude-haiku-5-5' }
      },
    },
    agent: {
      register: async (spec) => {
        seen.registered.push(spec)
        if (options.registers === 'throws') throw new Error('agent types are closed')
        return { agent: options.registers === 'elsewhere' ? 'other:' + spec.name : 'cc-modpack:' + spec.name, dispose: async () => {} }
      },
      spawn: async (args) => {
        seen.spawns.push(args)
        if (options.spawn === 'denied') return { deny: 'agents are off' }
        if (options.spawn === 'no id') return { model: 'claude-haiku-5-5' }
        return { model: 'claude-haiku-5-5', agentId: 'agent-' + seen.spawns.length }
      },
    },
    clock: {
      sleep: (ms, sleepOptions) =>
        new Promise((resolve, reject) => {
          sleeping.push(resolve)
          sleepOptions?.signal?.addEventListener('abort', () => reject(new Error('aborted')))
        }),
    },
  }
  return { host, ...seen, timeUp: () => sleeping.splice(0).forEach((wake) => wake()) }
}

/** Lets the pending promise chains run, so a call reaches its wait. */
const settle = async (): Promise<void> => {
  for (let n = 0; n < 20; n += 1) await Promise.resolve()
}

test('attributionOff reads the variable as Claude Code does: 0, false, no or off, in any case, trimmed', () => {
  for (const value of ['0', 'false', 'No', ' OFF ', 'off']) expect(attributionOff(value)).toBe(true)
  for (const value of [undefined, '', '1', 'true', 'yes', 'zero']) expect(attributionOff(value)).toBe(false)
})

test("agentPrompt: the system text as instructions, the prompt, then the schema's shape in words", () => {
  expect(agentPrompt(REQUEST)).toBe(
    '<instructions>\nAnswer in one word.\n</instructions>\n\nIs the sky blue?\n\nReply with one JSON object that matches this JSON schema, and nothing else:\n' + JSON.stringify(REQUEST.schema),
  )
  expect(agentPrompt({ prompt: 'Draft a rule.' })).toBe('Draft a rule.')
  expect(agentPrompt({ system: '', prompt: 'Draft a rule.' })).toBe('Draft a rule.')
})

test('completed and reported: the text, or why there is none', () => {
  expect(completed({ isAnswered: true, text: 'ok', usage: USAGE, model: 'm' })).toEqual({ kind: 'text', text: 'ok' })
  expect(completed({ isAnswered: false, reason: 'api-error', status: 429, error: 'rate_limit', usage: USAGE })).toEqual({ kind: 'failed', reason: 'the model call failed (rate_limit, HTTP 429)' })
  expect(completed({ isAnswered: false, reason: 'api-error', status: null, error: 'unknown', usage: USAGE })).toEqual({ kind: 'failed', reason: 'the model call failed (unknown)' })
  expect(completed({ isAnswered: false, reason: 'empty-reply', usage: USAGE })).toEqual({ kind: 'failed', reason: 'the model gave no text' })
  expect(completed({ isAnswered: false, reason: 'aborted', usage: USAGE })).toEqual({ kind: 'failed', reason: 'the model call ran out of time' })
  expect(reported({ status: 'completed', text: '{"a": 1}' })).toEqual({ kind: 'text', text: '{"a": 1}' })
  expect(reported({ status: 'completed', text: ' \n' })).toEqual({ kind: 'failed', reason: 'the model gave no text' })
  expect(reported({ status: 'stopped', text: '' })).toEqual({ kind: 'failed', reason: 'the model call agent stopped before it answered' })
  expect(reported({ status: 'failed', text: 'x' })).toEqual({ kind: 'failed', reason: 'the model call agent failed before it answered' })
})

test('with the billing line on or unset, a call goes straight to $.model.complete and starts no agent', async () => {
  for (const env of [{}, { CLAUDE_CODE_ATTRIBUTION_HEADER: '1' }]) {
    const at = fake(env)
    expect(await callModel(at.host, new ModelCalls(), REQUEST)).toEqual({ kind: 'text', text: 'Yes' })
    expect(at.completes).toEqual([{ model: 'haiku', system: 'Answer in one word.', prompt: 'Is the sky blue?', schema: REQUEST.schema, maxTokens: 64, effort: 'low', timeoutMs: 5_000 }])
    expect([at.registered, at.spawns]).toEqual([[], []])
  }
})

test("with the billing line off, a call runs as the pack's no-tool agent type for its model, and its report is the reply", async () => {
  const at = fake({ CLAUDE_CODE_ATTRIBUTION_HEADER: '0' })
  const calls = new ModelCalls()
  const first = callModel(at.host, calls, REQUEST)
  await settle()
  const registered = (name: string, model: string) => ({
    name,
    description: 'Answers one model call for a cc-modpack feature. Only the pack starts it.',
    prompt: expect.stringContaining('You have no tools.'),
    tools: [],
    omitClaudeMd: true,
    maxTurns: 1,
    model,
  })
  expect(at.registered).toEqual([registered('model-call-1', 'haiku')])
  // A spawn takes only a model alias, so the type names the model and the spawn names none.
  expect(at.spawns).toEqual([{ subagentType: 'cc-modpack:model-call-1', prompt: agentPrompt(REQUEST), description: 'Test: one call' }])
  calls.deliver('agent-1', { status: 'completed', text: '{"answer": "yes"}' })
  expect(await first).toEqual({ kind: 'text', text: '{"answer": "yes"}' })
  // A model's type is registered once per load; a full model id gets a type of its own.
  const second = callModel(at.host, calls, REQUEST)
  await settle()
  calls.deliver('agent-2', { status: 'completed', text: 'no' })
  expect(await second).toEqual({ kind: 'text', text: 'no' })
  const third = callModel(at.host, calls, { ...REQUEST, model: 'claude-sonnet-5-5' })
  await settle()
  calls.deliver('agent-3', { status: 'completed', text: 'maybe' })
  expect(await third).toEqual({ kind: 'text', text: 'maybe' })
  expect(at.registered).toEqual([registered('model-call-1', 'haiku'), registered('model-call-2', 'claude-sonnet-5-5')])
  expect(at.spawns.map((spawn) => spawn.subagentType)).toEqual(['cc-modpack:model-call-1', 'cc-modpack:model-call-1', 'cc-modpack:model-call-2'])
  expect(at.completes).toEqual([])
  for (const type of ['cc-modpack:model-call-1', 'cc-modpack:model-call-12']) expect(CALL_AGENTS.test(type)).toBe(true)
  for (const type of ['cc-modpack:model-call', 'cc-modpack:watchdog', 'other:model-call-1']) expect(CALL_AGENTS.test(type)).toBe(false)
})

test('an agent call that outlives its time fails, and its late report is dropped', async () => {
  const at = fake({ CLAUDE_CODE_ATTRIBUTION_HEADER: 'off' })
  const calls = new ModelCalls()
  const call = callModel(at.host, calls, REQUEST)
  await settle()
  at.timeUp()
  expect(await call).toEqual({ kind: 'failed', reason: 'the model call ran out of time' })
  calls.deliver('agent-1', { status: 'completed', text: 'late' })
  // A report that comes first ends the wait, and the sleep is cut short.
  const next = callModel(at.host, calls, REQUEST)
  await settle()
  calls.deliver('agent-2', { status: 'stopped', text: '' })
  expect(await next).toEqual({ kind: 'failed', reason: 'the model call agent stopped before it answered' })
})

test('an agent that cannot be registered or started fails the call with why, and a failed registration holds for the load', async () => {
  const unregistered = fake({ CLAUDE_CODE_ATTRIBUTION_HEADER: '0' }, { registers: 'throws' })
  const calls = new ModelCalls()
  expect(await callModel(unregistered.host, calls, REQUEST)).toEqual({ kind: 'failed', reason: 'the model call agent for haiku could not be registered: agent types are closed' })
  expect(await callModel(unregistered.host, calls, REQUEST)).toEqual({ kind: 'failed', reason: 'the model call agent for haiku could not be registered: agent types are closed' })
  expect([unregistered.registered.length, unregistered.spawns.length]).toEqual([1, 0])
  const misnamed = fake({ CLAUDE_CODE_ATTRIBUTION_HEADER: '0' }, { registers: 'elsewhere' })
  expect(await callModel(misnamed.host, new ModelCalls(), REQUEST)).toEqual({ kind: 'failed', reason: 'the model call agent registered as other:model-call-1, not cc-modpack:model-call-1' })
  const denied = fake({ CLAUDE_CODE_ATTRIBUTION_HEADER: '0' }, { spawn: 'denied' })
  expect(await callModel(denied.host, new ModelCalls(), REQUEST)).toEqual({ kind: 'failed', reason: 'the model call agent could not start: agents are off' })
  const anonymous = fake({ CLAUDE_CODE_ATTRIBUTION_HEADER: '0' }, { spawn: 'no id' })
  expect(await callModel(anonymous.host, new ModelCalls(), REQUEST)).toEqual({ kind: 'failed', reason: 'the model call agent started with no id, so its reply cannot be read' })
})
