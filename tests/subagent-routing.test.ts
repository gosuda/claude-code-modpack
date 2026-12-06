import type { AgentSpawnInput, HttpInit, HttpResponse, On } from 'claude-code'
import { expect, mock, test, type Engine } from 'claude-code/testing'
import { parse, type Provider } from '../hooks/core/config'
import { EnvKeys } from '../hooks/core/key-variable'
import { Outbound } from '../hooks/core/outbound'
import { CATALOG, routerFor } from '../hooks/core/routes'
import { routeCaught, routeRequest, type Routing } from '../hooks/features/subagent-routing'
import { inheritsMark, MESSAGES_URL, providerOf, routingTable, targetOf, type Table } from '../hooks/features/subagent-routing.lib'

// Fake keys: every request in this file goes to the fake provider beneath the pack.
const MINIMAX_KEY = 'mm-fake-key-2c7e91b4d0'
const ZAI_KEY = 'za-fake-key-6a03f5c8e1'
const DEEPSEEK_KEY = 'ds-fake-key-94d2b7a1f6'
const ON = {
  subagent_routing: true,
  subagent_routing_explore_route: 'minimax',
  subagent_routing_plan_route: 'zai',
  subagent_routing_extra_routes: 'Reviewer=deepseek, stays=claude',
  minimax_key: MINIMAX_KEY,
  zai_key: ZAI_KEY,
  deepseek_key: DEEPSEEK_KEY,
} as const
const ANTHROPIC = 'https://api.anthropic.com/v1/messages?beta=true'
const COUNT = 'https://api.anthropic.com/v1/messages/count_tokens?beta=true'
const MINIMAX = 'https://api.minimax.io/anthropic/v1/messages'
const CLAUDE = 'claude-opus-5-5'
const MARK = 'MiniMax-M4'
const USER_ID = 'user_abc_account_def_session_ghi'
const REFUSED = 'Refused by Subagent routing: '

type Answer = HttpResponse | { readonly deny: string }
type Sent = { readonly url: string; readonly init: HttpInit }

const json = (status: number, body: unknown): HttpResponse => ({ status, ok: status >= 200 && status < 300, headers: { 'content-type': 'application/json' }, text: JSON.stringify(body) })
const STREAM: HttpResponse = { status: 200, ok: true, headers: { 'content-type': 'text/event-stream' }, text: 'event: message_stop\ndata: {"type":"message_stop"}\n\n' }

/** An engine Messages body with the fields S2d saw, the mark or a Claude model as its model. */
function body(model: string, extra: Readonly<Record<string, unknown>> = {}): string {
  return JSON.stringify({
    model,
    max_tokens: 1000,
    stream: true,
    system: [{ type: 'text', text: 'You are a search agent.' }],
    messages: [{ role: 'user', content: 'Read the notes.' }],
    tools: [{ name: 'Read', description: 'Reads a file.', input_schema: { type: 'object' } }],
    metadata: { user_id: USER_ID },
    thread: { type: 'create' },
    ...extra,
  })
}

const countBody = (model: string): string => JSON.stringify({ model, messages: [{ role: 'user', content: 'Read the notes.' }], tools: [] })
const engineInit = (text: string): HttpInit => ({ method: 'POST', headers: { authorization: '[redacted]', 'content-type': 'application/json' }, body: text, compress: 'gzip' })

/** agent.spawn beneath the pack: an agent starts on the model asked for, else its parent's. */
const spawner = (on: On): void => {
  on('agent.spawn', ($$, e) => ({ model: e.model ?? e.parentModel, agentId: 'agent-1' }))
}

// The kit raises no engine request, so the http.fetch hook's body is called here
// as the engine's chain calls it: `next` is the network beneath, which records
// each request and gives `answer`.

/** This load's routing for the options, as installSubagentRouting builds it, with its receipts kept in `notes`. */
function routingOf(options: Readonly<Record<string, unknown>>, notes: string[]): Routing {
  const { config } = parse(options)
  const outbound = new Outbound(options)
  const router = routerFor(config, outbound, new EnvKeys([], null))
  const settings = config.subagent_routing
  if (router === null || !settings.enabled) throw new Error('routing is off')
  return { table: routingTable(settings, (provider) => router.model(provider)), router, fellBack: (note) => notes.push(note), outbound }
}

type Network = { readonly sent: Sent[]; readonly answer: (url: string) => Answer }

function network(answer: (url: string) => Answer = () => STREAM): Network {
  return { sent: [], answer }
}

/** The chain beneath the hook, as raised by `plugin` ('engine' for an engine request); `called` as a catch handler reads it. */
function chain(net: Network, plugin = 'engine', called = false) {
  const send = async (e: { readonly url: string; readonly init?: HttpInit }) => {
    net.sent.push({ url: e.url, init: e.init ?? {} })
    const answered = net.answer(e.url)
    return 'deny' in answered ? answered : { value: answered }
  }
  return Object.assign(send, { origin: { plugin }, called })
}

/** The engine's `$` as the hook reads it: the main loop on `model`. */
const mainOn = (model: string) => ({ session: { model: async () => model } })

/** One engine request through the hook. */
function request(routing: Routing, net: Network, url: string, text: string, main = CLAUDE) {
  const init = engineInit(text)
  return routeRequest(routing, mainOn(main), { url, init }, chain(net))
}

const ENGINE = { plugin: 'engine', tier: 'core' } as const
const spawn = ($: Engine, subagentType: string, extra: Partial<AgentSpawnInput> = {}) =>
  $.agent.spawn({ tool_use_id: 'toolu_1', prompt: 'Look around.', description: 'Probe', subagentType, provider: ENGINE, parentModel: CLAUDE, background: false, fork: false, ...extra })

/** What /modpack reads beneath the pack. A test registers it before its first call on `$`. */
function floor(on: On): void {
  mock.env(on, {})
  on('settings.read', () => ({ value: {} }))
}

async function modpack($: Engine): Promise<string> {
  const shown = await $.command.run({ command: 'modpack', args: '', origin: { kind: 'composer' }, presentation: { isFullscreen: false, columns: 400 } })
  return shown.text ?? ''
}

function parsed(sent: Sent | undefined): Record<string, unknown> {
  const text = sent?.init.body
  if (typeof text !== 'string') throw new Error('no text body was sent')
  const value: unknown = JSON.parse(text)
  if (typeof value !== 'object' || value === null || Array.isArray(value)) throw new Error('the body is not an object')
  return { ...value }
}

// Off.

test('off: no agent is marked', { options: { subagent_routing_explore_route: 'minimax', minimax_key: MINIMAX_KEY } }, async ($, on) => {
  spawner(on)
  expect((await spawn($, 'Explore')).model).toBe(CLAUDE)
})

// The mark.

test('agent.spawn marks each routed type in any case, over the call\'s own model, and leaves forks, resumes, workflow agents and other types alone', { options: ON }, async ($, on) => {
  spawner(on)
  const modelOf = async (type: string, extra: Partial<AgentSpawnInput> = {}) => (await spawn($, type, extra)).model
  expect(await modelOf('Explore')).toBe(MARK)
  expect(await modelOf('explore')).toBe(MARK)
  expect(await modelOf('EXPLORE', { model: 'haiku' })).toBe(MARK)
  expect(await modelOf('Plan')).toBe('glm-5.4')
  expect(await modelOf('reviewer')).toBe('deepseek-v4-pro')
  expect(await modelOf('stays')).toBe(CLAUDE)
  expect(await modelOf('general-purpose')).toBe(CLAUDE)
  expect(await modelOf('Explore', { fork: true })).toBe(CLAUDE)
  expect(await modelOf('Explore', { resume: { agentId: 'agent-0' } })).toBe(CLAUDE)
  expect(await modelOf('Explore', { workflow: { runId: 'wf_1', agentIndex: 1 } })).toBe(CLAUDE)
})

const CLASHING = {
  subagent_routing: true,
  subagent_routing_explore_route: 'minimax',
  subagent_routing_plan_route: 'deepseek',
  subagent_routing_general_route: 'zai',
  routes_minimax_model: 'shared-1',
  routes_deepseek_model: 'shared-1',
  routes_zai_model: 'claude-sonnet-4-5',
  minimax_key: MINIMAX_KEY,
  zai_key: ZAI_KEY,
  deepseek_key: DEEPSEEK_KEY,
} as const
const SHARED = 'MiniMax and DeepSeek use the same model id shared-1, so their requests cannot be told apart; set another model for one in /config'
const CLAUDE_MARK = 'the Z.ai model id claude-sonnet-4-5 names a Claude model, which the main loop may run on; set another in /config'

test('a route model id that names a Claude model, or that two providers share, refuses its routes with the reason in /modpack', { options: CLASHING }, async ($, on) => {
  spawner(on)
  floor(on)
  expect((await spawn($, 'Explore')).deny).toBe(REFUSED + SHARED)
  expect((await spawn($, 'Plan')).deny).toBe(REFUSED + SHARED)
  expect((await spawn($, 'general-purpose')).deny).toBe(REFUSED + CLAUDE_MARK)
  const shown = await modpack($)
  expect(shown).toContain(SHARED)
  expect(shown).toContain(CLAUDE_MARK)
})

test('such a model id is no mark, so a request naming it goes on untouched', async () => {
  const net = network()
  const routing = routingOf(CLASHING, [])
  expect([...routing.table.marks]).toEqual([])
  for (const model of ['shared-1', 'claude-sonnet-4-5']) expect(await request(routing, net, ANTHROPIC, body(model))).toEqual({ value: STREAM })
  expect(net.sent).toEqual([{ url: ANTHROPIC, init: engineInit(body('shared-1')) }, { url: ANTHROPIC, init: engineInit(body('claude-sonnet-4-5')) }])
})

// An agent a routed agent starts.

const CHILD = { parentAgentId: 'routed-1', parentModel: MARK } as const

test('a child of a routed agent whose type is not routed runs on the main loop\'s model, from the last spawn on main', { options: ON }, async ($, on) => {
  spawner(on)
  // The routed parent, spawned on main, which runs on CLAUDE.
  expect((await spawn($, 'Explore')).model).toBe(MARK)
  expect((await spawn($, 'general-purpose', CHILD)).model).toBe(CLAUDE)
  expect((await spawn($, 'stays', CHILD)).model).toBe(CLAUDE)
  // A later spawn on main records the model main runs on now.
  await spawn($, 'general-purpose', { parentModel: 'claude-sonnet-5-5' })
  expect((await spawn($, 'general-purpose', CHILD)).model).toBe('claude-sonnet-5-5')
  // A spawn inside an agent that is not routed records nothing.
  await spawn($, 'stays', { parentAgentId: 'plain-1', parentModel: 'claude-opus-5-5' })
  expect((await spawn($, 'general-purpose', CHILD)).model).toBe('claude-sonnet-5-5')
})

test('without a spawn on main to read, the child gets $.session.model()', { options: ON }, async ($, on) => {
  spawner(on)
  on('session.model', () => ({ value: 'claude-haiku-5-5' }))
  expect((await spawn($, 'general-purpose', CHILD)).model).toBe('claude-haiku-5-5')
})

test('a child with its own model or route, a fork, a resume and a workflow agent are left as they come', { options: ON }, async ($, on) => {
  spawner(on)
  on('session.model', () => ({ value: CLAUDE }))
  const modelOf = async (type: string, extra: Partial<AgentSpawnInput>) => (await spawn($, type, { ...CHILD, ...extra })).model
  expect(await modelOf('general-purpose', { model: 'haiku' })).toBe('haiku')
  expect(await modelOf('Plan', {})).toBe('glm-5.4')
  expect(await modelOf('general-purpose', { fork: true })).toBe(MARK)
  expect(await modelOf('general-purpose', { resume: { agentId: 'agent-0' } })).toBe(MARK)
  expect(await modelOf('general-purpose', { workflow: { runId: 'wf_1', agentIndex: 1 } })).toBe(MARK)
  // A parent on Claude passes nothing on.
  expect(await modelOf('general-purpose', { parentModel: 'claude-sonnet-5-5' })).toBe('claude-sonnet-5-5')
})

test('a child whose main model cannot be read is refused, never started on its parent\'s mark', { options: ON }, async ($, on) => {
  spawner(on)
  on('session.model', () => ({ deny: 'no model here' }))
  expect((await spawn($, 'general-purpose', CHILD)).deny).toBe(REFUSED + 'the routing check failed, so the agent was not started')
  // A spawn the pack leaves alone does not ask for the model, so it is not refused.
  expect((await spawn($, 'general-purpose', { ...CHILD, model: 'haiku' })).model).toBe('haiku')
})

test('an agent the engine starts on a model other than its mark leaves a receipt', { options: ON }, async ($, on) => {
  on('agent.spawn', () => ({ model: 'claude-sonnet-4-5', agentId: 'agent-1' }))
  floor(on)
  expect((await spawn($, 'Explore')).model).toBe('claude-sonnet-4-5')
  expect(await modpack($)).toContain('Explore agents run on claude-sonnet-4-5, not on MiniMax: the engine did not keep the model id MiniMax-M4')
})

// The request.

test('a request that names a mark goes to its provider with its key and model, without metadata, and the provider\'s answer comes back as sent', async () => {
  const net = network()
  const notes: string[] = []
  expect(await request(routingOf(ON, notes), net, ANTHROPIC, body(MARK))).toEqual({ value: STREAM })
  expect(net.sent.map(({ url }) => url)).toEqual([MINIMAX])
  const [sent] = net.sent
  expect(sent?.init.headers).toEqual({ 'content-type': 'application/json', 'anthropic-version': '2023-06-01', authorization: 'Bearer ' + MINIMAX_KEY, 'user-agent': 'cc-modpack/0.1.0' })
  expect(sent?.init.compress).toBe(undefined)
  const sentBody = parsed(sent)
  expect(Object.keys(sentBody).sort()).toEqual(['max_tokens', 'messages', 'model', 'stream', 'system', 'tools'])
  expect(sentBody['model']).toBe(MARK)
  expect(String(sent?.init.body)).not.toContain(USER_ID)
  expect(notes).toEqual([])
})

test('the main loop\'s requests, a plugin\'s own fetch and bodies that only mention a mark go on untouched', async () => {
  const net = network()
  const routing = routingOf(ON, [])
  const mention = body(CLAUDE, { messages: [{ role: 'assistant', content: [{ type: 'tool_use', id: 'toolu_2', name: 'Agent', input: { model: MARK } }] }] })
  const asked: readonly (readonly [string, string])[] = [
    [ANTHROPIC, body(CLAUDE)],
    [ANTHROPIC, mention],
    [COUNT, countBody(CLAUDE)],
  ]
  for (const [url, text] of asked) expect(await request(routing, net, url, text)).toEqual({ value: STREAM })
  const own = { url: ANTHROPIC, init: engineInit(body(MARK)) }
  expect(await routeRequest(routing, mainOn(CLAUDE), own, chain(net, 'other'))).toEqual({ value: STREAM })
  expect(net.sent).toEqual([...asked.map(([url, text]) => ({ url, init: engineInit(text) })), own])
})

test('while the main loop runs on a mark, no request naming it is routed, and a receipt says why', async () => {
  const net = network()
  const notes: string[] = []
  expect(await request(routingOf(ON, notes), net, ANTHROPIC, body(MARK), MARK)).toEqual({ value: STREAM })
  expect(net.sent).toEqual([{ url: ANTHROPIC, init: engineInit(body(MARK)) }])
  expect(notes).toEqual(["the main loop runs on MiniMax-M4, the MiniMax route's model id, so no request naming it is routed"])
})

test('count_tokens goes to MiniMax, which counts, and is estimated here for Z.ai, which does not; a receipt names each way', async () => {
  const counted = json(200, { input_tokens: 4321 })
  const net = network(() => counted)
  const notes: string[] = []
  const routing = routingOf(ON, notes)
  expect(await request(routing, net, COUNT, countBody(MARK))).toEqual({ value: counted })
  expect(net.sent.map(({ url }) => url)).toEqual([MINIMAX + '/count_tokens'])
  const estimated = await request(routing, net, COUNT, countBody('glm-5.4'))
  if (estimated.deny !== undefined) throw new Error(estimated.deny)
  expect(estimated.value.status).toBe(200)
  const tokens: unknown = JSON.parse(estimated.value.text)
  expect(tokens).toEqual({ input_tokens: expect.any(Number) })
  expect(net.sent).toHaveLength(1)
  expect(notes).toEqual(['count_tokens goes to MiniMax', 'count_tokens is estimated here, because Z.ai has no count_tokens endpoint'])
})

test('a request for no output on the mark, sent as a routed agent ends, gets an empty reply here: nothing is sent and no receipt is left', async () => {
  const net = network()
  const notes: string[] = []
  const answered = await request(routingOf(ON, notes), net, ANTHROPIC, body(MARK, { max_tokens: 0, stream: undefined, safeguards: [{ type: 'x' }] }))
  if (answered.deny !== undefined) throw new Error(answered.deny)
  expect(JSON.parse(answered.value.text)).toMatchObject({ type: 'message', model: MARK, content: [], stop_reason: 'max_tokens' })
  expect(net.sent).toEqual([])
  expect(notes).toEqual([])
})

// Refusal: whatever fails, a request that names a mark never reaches Claude.

type Failure = {
  readonly name: string
  readonly options: Readonly<Record<string, string | boolean>>
  readonly text: string
  readonly answer: (url: string) => Answer
  readonly reason: string
  readonly sentTo: readonly string[]
}

const continued = body(MARK, { thread: { type: 'continue', previous_message_id: 'msg_1' }, messages: [{ role: 'user', content: 'and then?' }] })
const FAILURES: readonly Failure[] = [
  { name: 'no key', options: { subagent_routing: true, subagent_routing_explore_route: 'minimax' }, text: body(MARK), answer: () => STREAM, reason: 'no MiniMax key is set; run /modpack keys, or set MINIMAX_API_KEY and approve it in /config (Keys · approved variables)', sentTo: [] },
  {
    name: 'a continued conversation, with its fix',
    options: ON,
    text: continued,
    answer: () => STREAM,
    reason: 'the request continues a Message Threads conversation, which MiniMax does not keep; restart Claude Code with Subagent routing on, so the session starts with Message Threads off',
    sentTo: [],
  },
  { name: 'a body that is no Messages request', options: ON, text: body(MARK, { messages: 'not a list' }), answer: () => STREAM, reason: 'the request body is not a Messages request (at messages)', sentTo: [] },
  { name: 'no max_tokens', options: ON, text: body(MARK, { max_tokens: undefined }), answer: () => STREAM, reason: 'the request has no max_tokens', sentTo: [] },
  { name: 'a provider 401', options: ON, text: body(MARK), answer: () => json(401, { type: 'error', error: { type: 'authentication_error', message: 'bad key' } }), reason: 'MiniMax answered HTTP 401', sentTo: [MINIMAX] },
  { name: 'a provider 529', options: ON, text: body(MARK), answer: () => json(529, { type: 'error', error: { type: 'overloaded_error', message: 'busy' } }), reason: 'MiniMax answered HTTP 529', sentTo: [MINIMAX] },
  { name: 'a refusal beneath', options: ON, text: body(MARK), answer: () => ({ deny: 'web fetch refused by policy' }), reason: 'web fetch refused by policy', sentTo: [MINIMAX] },
]

for (const failure of FAILURES) {
  test('refused with its cause and a receipt, never sent to Claude: ' + failure.name, async () => {
    const net = network(failure.answer)
    const notes: string[] = []
    expect(await request(routingOf(failure.options, notes), net, ANTHROPIC, failure.text)).toEqual({ deny: REFUSED + failure.reason })
    expect(net.sent.map(({ url }) => url)).toEqual([...failure.sentTo])
    expect(notes.at(-1)).toBe(failure.reason)
  })
}

test('a send that rejects is refused with its message, the key masked', async () => {
  const notes: string[] = []
  const routing = routingOf(ON, notes)
  const rejecting = Object.assign(async () => Promise.reject(new Error('connect ECONNREFUSED, sent Bearer ' + MINIMAX_KEY)), { origin: { plugin: 'engine' } })
  const refused = await routeRequest(routing, mainOn(CLAUDE), { url: ANTHROPIC, init: engineInit(body(MARK)) }, rejecting)
  expect(refused).toEqual({ deny: REFUSED + 'could not reach MiniMax: connect ECONNREFUSED, sent Bearer ⟦SECRET:MINIMAX_KEY:REDACTED⟧' })
  expect(JSON.stringify(notes)).not.toContain(MINIMAX_KEY)
})

test('the catch refuses a routed request its hook never sent, checks the replay of one it sent, and passes every other request on', async () => {
  const notes: string[] = []
  const routing = routingOf(ON, notes)
  const marked = { url: ANTHROPIC, init: engineInit(body(MARK)) }
  const unsent = network()
  expect(await routeCaught(routing, mainOn(CLAUDE), marked, chain(unsent, 'engine', false))).toEqual({ deny: REFUSED + 'the routing check failed, so the request was not sent' })
  expect(unsent.sent).toEqual([])
  const failing = network(() => json(401, {}))
  expect(await routeCaught(routing, mainOn(CLAUDE), marked, chain(failing, 'engine', true))).toEqual({ deny: REFUSED + 'MiniMax answered HTTP 401' })
  const fine = network()
  expect(await routeCaught(routing, mainOn(CLAUDE), marked, chain(fine, 'engine', true))).toEqual({ value: STREAM })
  const main = network()
  const plain = { url: ANTHROPIC, init: engineInit(body(CLAUDE)) }
  expect(await routeCaught(routing, mainOn(CLAUDE), plain, chain(main, 'engine', false))).toEqual({ value: STREAM })
  expect(main.sent).toEqual([plain])
})

// Session start: Message Threads.

/** The engine beneath the pack at session start, as Privacy's tests stand it: env.get and env.set share one table. */
function startFloor(on: On, held?: string): ReadonlyMap<string, string> {
  const vars = new Map<string, string>()
  on('session.start', ($$, e) => ({ cwd: e.cwd }))
  on('command.register', ($$, e) => ({ value: { command: e.name } }))
  on('settings.read', () => ({ value: {} }))
  on('env.get', ($$, e) => ({ value: vars.get(e.name) }))
  on('env.set', ($$, e) => {
    if (e.name === held) return { value: { deny: 'held by policy' } }
    if (e.value === undefined) vars.delete(e.name)
    else vars.set(e.name, e.value)
    return { value: {} }
  })
  return vars
}

const start = ($: Engine) => $.session.start({ cwd: '/tmp/modpack-test', surface: null, isInteractive: false })

test('on: session start turns Message Threads off, and the row says so', { options: ON }, async ($, on) => {
  const vars = startFloor(on)
  await start($)
  expect(Object.fromEntries(vars)).toEqual({ CLAUDE_CODE_TETHER_LIVE: '0' })
  expect(await modpack($)).toMatch(/\n {2}Subagent routing +on: Message Threads are off for this session, so each request sends the whole conversation\n/)
})

test('with every route on Claude, session start leaves Message Threads alone', { options: { subagent_routing: true, minimax_key: MINIMAX_KEY } }, async ($, on) => {
  const vars = startFloor(on)
  await start($)
  expect(vars.size).toBe(0)
  expect(await modpack($)).toMatch(/\n {2}Subagent routing +on\n/)
})

test('a refused set leaves a receipt, and routing keeps running', { options: ON }, async ($, on) => {
  const vars = startFloor(on, 'CLAUDE_CODE_TETHER_LIVE')
  spawner(on)
  await start($)
  expect(vars.size).toBe(0)
  expect(await modpack($)).toMatch(/\n {2}Subagent routing +on, fell back: Message Threads stay as they were, because CLAUDE_CODE_TETHER_LIVE was not set: held by policy\n/)
  expect((await spawn($, 'Explore')).model).toBe(MARK)
})

test('off: session start sets nothing', { options: { subagent_routing_explore_route: 'minimax', minimax_key: MINIMAX_KEY } }, async ($, on) => {
  const vars = startFloor(on)
  await start($)
  expect(vars.size).toBe(0)
})

// Pure logic.

test('inheritsMark: only an agent with no model of its own, started inside a routed agent', () => {
  const table = routingTable(ROUTES, modelOf)
  const child = { subagentType: 'Plan', fork: false, parentModel: 'MiniMax-M4' }
  expect(inheritsMark(table, child)).toBe(true)
  expect(inheritsMark(table, { ...child, parentModel: CLAUDE })).toBe(false)
  expect(inheritsMark(table, { ...child, model: 'haiku' })).toBe(false)
  expect(inheritsMark(table, { ...child, fork: true })).toBe(false)
  expect(inheritsMark(table, { ...child, resume: { agentId: 'a' } })).toBe(false)
  expect(inheritsMark(table, { ...child, workflow: { runId: 'wf_1' } })).toBe(false)
})

const ROUTES = { explore: 'minimax', plan: 'claude', general: 'openrouter', extra: [{ agentType: 'Scout', route: 'minimax' }] } as const
const modelOf = (provider: Provider): string => CATALOG[provider].models[0].id

test('routingTable keys types in lower case, gives each used provider one mark, and lists no problem when marks are distinct', () => {
  const table = routingTable(ROUTES, modelOf)
  expect([...table.types.keys()]).toEqual(['explore', 'general-purpose', 'scout'])
  expect([...table.marks]).toEqual([
    ['MiniMax-M4', 'minimax'],
    ['openai/gpt-5.6-terra', 'openrouter'],
  ])
  expect(table.problems).toEqual([])
  expect(targetOf(table, { subagentType: 'SCOUT', fork: false })).toEqual({ kind: 'routed', provider: 'minimax', mark: 'MiniMax-M4' })
  expect(targetOf(table, { subagentType: 'Plan', fork: false })).toBe(null)
})

test('MESSAGES_URL takes /v1/messages and its count_tokens under any base path, and nothing else', () => {
  const taken = ['https://api.anthropic.com/v1/messages', 'https://api.anthropic.com/v1/messages?beta=true', 'https://proxy.example/x/v1/messages/count_tokens?beta=true', 'https://api.anthropic.com/v1/messages/']
  const left = ['https://api.anthropic.com/v1/models', 'https://api.anthropic.com/v1/messages/batches', 'https://api.anthropic.com/v1/messagesx', 'https://api.anthropic.com/v1/files']
  expect(taken.filter((url) => MESSAGES_URL.test(url))).toEqual(taken)
  expect(left.filter((url) => MESSAGES_URL.test(url))).toEqual([])
})

/** mulberry32: a seeded generator, so a failing case can be run again. */
function generator(seed: number): () => number {
  let state = seed >>> 0
  return () => {
    state = (state + 0x6d2b79f5) >>> 0
    let t = state
    t = Math.imul(t ^ (t >>> 15), t | 1)
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61)
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296
  }
}

test('property: a body is routed exactly when its top-level model is a mark, wherever else the mark appears', () => {
  const table: Table = routingTable(ROUTES, modelOf)
  const marks = [...table.marks.keys()]
  const others = [CLAUDE, 'claude-haiku-5-5', 'minimax-m4', 'MiniMax-M4 ', 'glm-5.4', '']
  for (let seed = 1; seed <= 400; seed += 1) {
    const next = generator(seed)
    const pick = <T,>(items: readonly T[]): T => {
      const item = items[Math.floor(next() * items.length)]
      if (item === undefined) throw new Error('pick from an empty list')
      return item
    }
    const isMarked = next() < 0.5
    const model = isMarked ? pick(marks) : pick(others)
    const stray = pick([...marks, ...others])
    const places: Readonly<Record<string, unknown>>[] = [
      { messages: [{ role: 'user', content: stray }] },
      { messages: [{ role: 'assistant', content: [{ type: 'tool_use', id: 't', name: 'Agent', input: { model: stray } }] }] },
      { system: [{ type: 'text', text: stray }] },
      { metadata: { model: stray } },
      {},
    ]
    const text = body(model, pick(places))
    const expected = isMarked ? (table.marks.get(model) ?? null) : null
    expect(providerOf(table, text), 'seed ' + seed).toBe(expected)
  }
  expect(providerOf(table, 'not json "MiniMax-M4"')).toBe(null)
  expect(providerOf(table, { base64: 'AAAA' })).toBe(null)
  expect(providerOf(table, undefined)).toBe(null)
})
