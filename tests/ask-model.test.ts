import type { HttpInit, HttpResponse, On } from 'claude-code'
import { expect, mock, test, type Engine, type Plugin } from 'claude-code/testing'
import { parse } from '../hooks/core/config'
import { hiddenTools, install, type FeatureContext, type FeatureModules } from '../hooks/core/install'
import { EnvKeys } from '../hooks/core/key-variable'
import { Outbound } from '../hooks/core/outbound'
import { Receipts } from '../hooks/core/receipts'
import { installAskModel } from '../hooks/features/ask-model'
import { modulesOf } from './fixtures/modules'

const TOOL = 'mcp__cc-modpack__ask_model'
// Fake keys: every request in this file goes to the fake provider below.
const OPENROUTER_KEY = 'or-fake-key-5e0c19a7d3'
const DEEPSEEK_KEY = 'ds-fake-key-81b4f2c6e0'
const ON = { ask_model: true, openrouter_key: OPENROUTER_KEY, deepseek_key: DEEPSEEK_KEY } as const
const ROUTES = ['minimax', 'moonshot', 'zai', 'deepseek', 'openrouter']
const OPENROUTER = 'https://openrouter.ai/api/v1/messages'
const DEEPSEEK = 'https://api.deepseek.com/anthropic/v1/messages'

type Sent = { readonly url: string; readonly init: HttpInit }
type Answer = HttpResponse | { readonly refuse: string }

const json = (status: number, body: unknown): HttpResponse => ({ status, ok: status >= 200 && status < 300, headers: { 'content-type': 'application/json' }, text: JSON.stringify(body) })
const messages = (text: string, model = 'fake-model-7'): HttpResponse =>
  json(200, { id: 'msg_fake', type: 'message', role: 'assistant', model, content: [{ type: 'text', text }], stop_reason: 'end_turn', usage: { input_tokens: 12, output_tokens: 34 } })

/** A provider beneath the pack: it records each request and gives `answer`, or refuses the fetch. */
function provider(on: On, answer: Answer = messages('FAKE-ANSWER')): Sent[] {
  const sent: Sent[] = []
  on('http.fetch', ($$, e) => {
    sent.push({ url: e.url, init: e.init ?? {} })
    return 'refuse' in answer ? { deny: answer.refuse } : { value: answer }
  })
  return sent
}

function bodyOf(sent: Sent | undefined): unknown {
  const body = sent?.init.body
  if (typeof body !== 'string') throw new Error('no text body was sent')
  return JSON.parse(body)
}

type Registered = { readonly name: string; readonly spec: Readonly<Record<string, unknown>> }

/** The engine beneath the pack at session start and /modpack, recording each tool registered. */
function floor(on: On, registeredAs?: (name: string) => string): Registered[] {
  const registered: Registered[] = []
  on('session.start', ($$, e) => ({ cwd: e.cwd }))
  on('command.register', ($$, e) => ({ value: { command: e.name } }))
  on('tool.register', ($$, e) => {
    registered.push({ name: e.name, spec: e })
    return { value: { tool: registeredAs === undefined ? 'mcp__cc-modpack__' + e.name : registeredAs(e.name) } }
  })
  on('settings.read', () => ({ value: {} }))
  mock.env(on, {})
  return registered
}

const start = ($: Engine) => $.session.start({ cwd: '/tmp/modpack-test', surface: null, isInteractive: false })
const ask = ($: Engine, input: Readonly<Record<string, unknown>>) => $.tool.call({ tool: TOOL, ...input })
const modpack = async ($: Engine): Promise<string> =>
  (await $.command.run({ command: 'modpack', args: '', origin: { kind: 'composer' }, presentation: { isFullscreen: false, columns: 200 } })).text ?? ''
const row = (text: string): RegExp => new RegExp('\\n {2}Ask model +' + text.replace(/[.*+?^${}()|[\]\\]/g, '\\$&') + '\\n')

// Off.

test('off: no tool is registered, no hook serves a call, and nothing is sent', { options: { openrouter_key: OPENROUTER_KEY } }, async ($, on) => {
  const registered = floor(on)
  const sent = provider(on)
  // The engine beneath answers a call that no hook of the pack serves.
  on('tool.run', () => ({ result: 'unserved' }))
  await start($)
  expect(registered).toEqual([])
  expect(await ask($, { prompt: 'Hello' })).toEqual({ result: 'unserved' })
  expect(sent).toEqual([])
})

// Registration.

test('on: session start registers ask_model, read-only, with each route, its model and its key in the description', { options: ON }, async ($, on) => {
  const registered = floor(on)
  await start($)
  expect(registered.map(({ name }) => name)).toEqual(['ask_model'])
  const spec = registered[0]?.spec ?? {}
  expect(spec['isReadOnly']).toBe(true)
  expect(spec['isConcurrencySafe']).toBe(true)
  // Left unset, so it waits behind ToolSearch as an MCP server's tool does.
  expect(spec['isDeferred']).toBe(undefined)
  expect(spec['inputSchema']).toEqual({
    type: 'object',
    properties: {
      prompt: { type: 'string', description: 'The whole question, with every piece of context the other model needs.' },
      route: { type: 'string', enum: ROUTES, description: 'The provider to ask. Leave it out to ask the default, openrouter.' },
    },
    required: ['prompt'],
    additionalProperties: false,
  })
  expect(String(spec['description']).split('\n').slice(-6)).toEqual([
    'Routes:',
    '- minimax: MiniMax-M4 (MiniMax, no key set)',
    '- moonshot: kimi-k3.1-pro (Moonshot, no key set)',
    '- zai: glm-5.4 (Z.ai, no key set)',
    '- deepseek: deepseek-v4-pro (DeepSeek)',
    '- openrouter: openai/gpt-5.6-terra (OpenRouter, the default)',
  ])
  expect(await modpack($)).toMatch(row('on'))
})

test('a tool registered under another name leaves a receipt', { options: ON }, async ($, on) => {
  floor(on, (name) => 'mcp__plugin_cc-modpack__' + name)
  await start($)
  expect(await modpack($)).toMatch(
    row('on, fell back: the tool registered as mcp__plugin_cc-modpack__ask_model, not ' + TOOL + ', so no hook serves it and /config cannot hide it'),
  )
})

// The test's $ has no tool.list, and a test's own hooks make no call, so a plugin beside the pack asks for the list.
const LISTER: Plugin = {
  name: 'lister',
  register(on) {
    on('command.run', { command: 'list-tools' }, async ($) => ({ text: (await $.tool.list()).map((tool) => tool.name).join(',') }))
  },
}

for (const [isOn, options] of [
  [true, ON],
  [false, { openrouter_key: OPENROUTER_KEY }],
] as const) {
  test('the tool list ' + (isOn ? 'shows' : 'hides') + ' ask_model while Ask model is ' + (isOn ? 'on' : 'off'), { options, plugins: [LISTER] }, async ($, on) => {
    on('tool.list', {}, () => ({ value: [TOOL, 'Bash'].map((name) => ({ name, description: name, mcp: name !== 'Bash' })) }))
    const listed = await $.command.run({ command: 'list-tools', args: '', origin: { kind: 'composer' }, presentation: { isFullscreen: false, columns: 100 } })
    expect(listed.text).toBe(isOn ? TOOL + ',Bash' : 'Bash')
  })
}

// Asking.

test('a call with no route asks the default route once, and the answer names the model and its token counts', { options: ON }, async ($, on) => {
  const sent = provider(on, messages('FAKE-ANSWER\nsecond line', 'openai/gpt-5.6-terra-0918'))
  expect(await ask($, { prompt: 'Is 91 prime?' })).toEqual({
    result: 'openai/gpt-5.6-terra-0918 answered through OpenRouter (12 input tokens, 34 output tokens):\n\nFAKE-ANSWER\nsecond line',
  })
  expect(sent.length).toBe(1)
  const [request] = sent
  expect(request?.url).toBe(OPENROUTER)
  expect(request?.init).toMatchObject({ method: 'POST', redirect: 'manual', timeoutMs: 120_000 })
  expect(request?.init.headers).toEqual({
    'content-type': 'application/json',
    'anthropic-version': '2023-06-01',
    authorization: 'Bearer ' + OPENROUTER_KEY,
    'user-agent': 'cc-modpack/0.2.0',
  })
  expect(bodyOf(request)).toEqual({ model: 'openai/gpt-5.6-terra', max_tokens: 32_000, messages: [{ role: 'user', content: 'Is 91 prime?' }] })
})

test('a call that names a route asks that route, with the model its description names', { options: { ...ON, routes_deepseek_model: 'deepseek-flash' } }, async ($, on) => {
  const registered = floor(on)
  const sent = provider(on, messages('7 times 13', 'deepseek-flash'))
  await start($)
  expect(String(registered[0]?.spec['description'])).toContain('\n- deepseek: deepseek-flash (DeepSeek)\n')
  expect(await ask($, { prompt: 'Is 91 prime?', route: 'deepseek' })).toEqual({
    result: 'deepseek-flash answered through DeepSeek (12 input tokens, 34 output tokens):\n\n7 times 13',
  })
  expect(sent.map(({ url }) => url)).toEqual([DEEPSEEK])
  expect(sent[0]?.init.headers?.['authorization']).toBe('Bearer ' + DEEPSEEK_KEY)
  expect(bodyOf(sent[0])).toMatchObject({ model: 'deepseek-flash' })
})

test('the default route follows its setting', { options: { ...ON, ask_model_default_route: 'deepseek' } }, async ($, on) => {
  const registered = floor(on)
  const sent = provider(on)
  await start($)
  expect(String(registered[0]?.spec['description'])).toContain('\n- deepseek: deepseek-v4-pro (DeepSeek, the default)\n')
  expect((await ask($, { prompt: 'Hello' })).result).toMatch(/^fake-model-7 answered through DeepSeek /)
  expect(sent.map(({ url }) => url)).toEqual([DEEPSEEK])
})

for (const [model, named] of [
  ['', 'A model it did not name'],
  ['two\nlines  id', 'two lines id'],
] as const) {
  test('the head names the model on one line, whatever the provider wrote for it: ' + JSON.stringify(model), { options: ON }, async ($, on) => {
    provider(on, messages('ok', model))
    expect((await ask($, { prompt: 'Hello' })).result).toBe(named + ' answered through OpenRouter (12 input tokens, 34 output tokens):\n\nok')
  })
}

test('the prompt leaves through the outbound gate: the pack\'s keys and known key formats are redacted', { options: ON }, async ($, on) => {
  const sent = provider(on)
  await ask($, { prompt: 'keys: ' + DEEPSEEK_KEY + ' and AKIAIOSFODNN7EXAMPLE' })
  expect(bodyOf(sent[0])).toMatchObject({ messages: [{ role: 'user', content: 'keys: ⟦SECRET:DEEPSEEK_KEY:REDACTED⟧ and ⟦SECRET:AWS_ACCESS_KEY:REDACTED⟧' }] })
})

// Refusals and failures: each is the call's error, and nothing goes to Claude in its place.

test('ask_model refuses an input it cannot read, with the reason, and sends nothing', { options: ON }, async ($, on) => {
  const sent = provider(on)
  // A deny at tool.run is the call's error, as a tool's own.
  const refused = async (input: Readonly<Record<string, unknown>>) => {
    const answer = await ask($, input)
    return [answer.isError, answer.text]
  }
  expect(await refused({})).toEqual([true, 'ask_model: prompt is missing: give the question as text'])
  expect(await refused({ prompt: 42 })).toEqual([true, 'ask_model: prompt must be the question as text'])
  expect(await refused({ prompt: ' \n ' })).toEqual([true, 'ask_model: prompt must not be empty'])
  for (const route of ['claude', 'MiniMax', null]) {
    expect(await refused({ prompt: 'Hello', route })).toEqual([
      true,
      'ask_model: route must be one of: minimax, moonshot, zai, deepseek, openrouter; leave it out to ask the default',
    ])
  }
  expect(sent).toEqual([])
})

test('a route with no key fails with the cause and sends nothing', { options: ON }, async ($, on) => {
  const sent = provider(on)
  expect(await ask($, { prompt: 'Hello', route: 'minimax' })).toMatchObject({ isError: true, text: 'no MiniMax key is set; run /modpack keys, or set MINIMAX_API_KEY and approve it in /config (Keys · approved variables)' })
  expect(sent).toEqual([])
})

for (const [what, answer, cause] of [
  ['a provider error', json(401, { type: 'error', error: { type: 'authentication_error', message: 'invalid x-api-key' } }), 'OpenRouter answered 401: invalid x-api-key'],
  ['a body that is not a Messages response', json(200, { hello: 'world' }), 'OpenRouter answered with a body that is not a Messages response'],
  ['a refused fetch', { refuse: 'connect ECONNREFUSED 127.0.0.1:443' }, 'could not reach OpenRouter: cc-modpack: $.http.fetch: connect ECONNREFUSED 127.0.0.1:443'],
] as const) {
  test('ask_model fails with the cause on ' + what + ', and /modpack keeps no receipt of it', { options: ON }, async ($, on) => {
    floor(on)
    const sent = provider(on, answer)
    expect(await ask($, { prompt: 'Hello' })).toMatchObject({ isError: true, text: cause })
    expect(sent.length).toBe(1)
    expect(await modpack($)).toMatch(row('on'))
  })
}

// The install context.

test('without provider routes in the install context, Ask model fails at install with a receipt and its tool hides', async ($, on) => {
  const { config } = parse(ON)
  const receipts = new Receipts()
  const ctx: FeatureContext = { outbound: new Outbound(ON), ownKeys: [], env: new EnvKeys([], null) }
  const modules: FeatureModules = { ...modulesOf(), ask_model: { tools: ['ask_model'], install: (settings, fellBack, given) => installAskModel(on, settings, fellBack, given) } }
  install(config, modules, receipts, ctx)
  expect(receipts.standing('ask_model')).toEqual({ kind: 'failed', reason: 'the install context has no provider routes' })
  expect([...hiddenTools(config, modules, receipts)]).toEqual(['ask_model'])
})
