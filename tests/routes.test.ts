import type { HttpInit, HttpResponse } from 'claude-code'
import { expect, test } from 'claude-code/testing'
import * as v from '../hooks/vendor/valibot/index.mjs'
import { parse, type Provider } from '../hooks/core/config'
import { EnvKeys } from '../hooks/core/key-variable'
import { Outbound } from '../hooks/core/outbound'
import { CATALOG, estimateTokens, routerFor, UNLISTED, type Fetch, type Rewrite, type Router } from '../hooks/core/routes'
import { tuningText } from '../hooks/features/model-tuning.lib'

const PROVIDERS: readonly Provider[] = ['minimax', 'moonshot', 'zai', 'deepseek', 'openrouter']
const KEYS = {
  minimax_key: 'mm-test-key-7c41a0f3e9',
  moonshot_key: 'ms-test-key-5b2d8e1f04',
  zai_key: 'za-test-key-9e3c7a6b12',
  deepseek_key: 'ds-test-key-1f8a4c2d77',
  openrouter_key: 'or-test-key-3d6b9e0a58',
} as const
const KEY_OF: { readonly [P in Provider]: string } = {
  minimax: KEYS.minimax_key,
  moonshot: KEYS.moonshot_key,
  zai: KEYS.zai_key,
  deepseek: KEYS.deepseek_key,
  openrouter: KEYS.openrouter_key,
}
const AWS_KEY = 'AKIAIOSFODNN7EXAMPLE'
const ENGINE = 'ENGINE-CREDENTIAL-'
const ATTRIBUTION = 'x-anthropic-billing-header: cc_version=2.1.337.0be; cc_entrypoint=sdk-cli; cc_prev_req=req_011Chhg'

// The allowlist, stated here apart from the implementation.
const SENT_KEYS = new Set(['model', 'messages', 'system', 'tools', 'tool_choice', 'max_tokens', 'stream'])
const SENT_HEADERS = ['anthropic-version', 'authorization', 'content-type', 'user-agent']
const NEVER_KEYS = new Set(['metadata', 'user_id', 'context_management', 'data_flow', 'diagnostics', 'output_config', 'thread', 'eager_input_streaming', 'defer_loading', 'citations', 'x_extra', 'betas', 'caller'])
const BLOCK_TYPES = new Set(['text', 'image', 'document', 'tool_use', 'tool_result', 'thinking'])

function routerWith(options: Readonly<Record<string, unknown>>, outbound?: Outbound): Router {
  const all = { subagent_routing: true, ...KEYS, ...options }
  const router = routerFor(parse(all).config, outbound ?? new Outbound(all), new EnvKeys([], null))
  if (router === null) throw new Error('routing is off')
  return router
}

function engineRequest(path: string, body: unknown, headers: Record<string, string> = {}): { url: string; init: HttpInit } {
  return { url: 'https://api.anthropic.com' + path + '?beta=true', init: { method: 'POST', headers, body: JSON.stringify(body), compress: 'gzip' } }
}

type Sent = { readonly url: string; readonly headers: Readonly<Record<string, string>>; readonly body: Record<string, unknown>; readonly init: HttpInit }

function sent(result: Rewrite): Sent {
  if (result.kind !== 'send') throw new Error('expected a send, got ' + result.kind + ': ' + JSON.stringify(result))
  const { body, headers } = result.init
  if (typeof body !== 'string' || headers === undefined) throw new Error('the send has no text body or no headers')
  const parsed: unknown = JSON.parse(body)
  if (typeof parsed !== 'object' || parsed === null || Array.isArray(parsed)) throw new Error('the body is not an object')
  return { url: result.url, headers, body: { ...parsed }, init: result.init }
}

/** Calls visit on every key and value at every depth. */
function walk(value: unknown, visit: (key: string, value: unknown) => void): void {
  if (Array.isArray(value)) {
    for (const item of value) walk(item, visit)
  } else if (typeof value === 'object' && value !== null) {
    for (const [key, item] of Object.entries(value)) {
      visit(key, item)
      walk(item, visit)
    }
  }
}

/** The blocks of each message and of each tool_result in a sent body. */
function blocks(body: Record<string, unknown>): readonly Record<string, unknown>[] {
  const found: Record<string, unknown>[] = []
  const add = (content: unknown): void => {
    if (!Array.isArray(content)) return
    for (const item of content) {
      if (typeof item !== 'object' || item === null) continue
      const block: Record<string, unknown> = { ...item }
      found.push(block)
      if (block['type'] === 'tool_result') add(block['content'])
    }
  }
  const messages = body['messages']
  if (Array.isArray(messages)) for (const message of messages) if (typeof message === 'object' && message !== null) add({ ...message }['content'])
  return found
}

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

type Random = { readonly chance: (p: number) => boolean; readonly below: (n: number) => number; readonly pick: <T>(items: readonly T[]) => T }

function randomOf(seed: number): Random {
  const next = generator(seed)
  const below = (n: number): number => Math.floor(next() * n)
  return {
    chance: (p) => next() < p,
    below,
    pick: <T,>(items: readonly T[]): T => {
      const item = items[below(items.length)]
      if (item === undefined) throw new Error('pick from an empty list')
      return item
    },
  }
}

const cache = { type: 'ephemeral' }

function randomText(r: Random, n: number): string {
  const words = ['read', 'the', 'file', 'config', '한국어', 'ünïcode', 'line\nbreak', '"quoted"', AWS_KEY, KEYS.minimax_key, KEYS.zai_key, 'secret=' + KEYS.openrouter_key]
  return Array.from({ length: 1 + r.below(6) }, () => r.pick(words)).join(' ') + ' #' + n
}

/** An engine body with every field S2d saw, plus what the allowlist must drop, at random. */
function randomBody(r: Random): { readonly body: Record<string, unknown>; readonly toolUses: number; readonly customTools: readonly string[]; readonly maxTokens: number } {
  let toolUses = 0
  let n = 0
  const text = (): Record<string, unknown> => ({ type: 'text', text: randomText(r, (n += 1)), ...(r.chance(0.3) ? { cache_control: cache } : {}), ...(r.chance(0.2) ? { citations: [] } : {}) })
  const resultParts = (): unknown[] =>
    Array.from({ length: r.below(4) }, () =>
      r.pick([text(), { type: 'tool_reference', tool_name: 'mcp__x__deferred' }, { type: 'image', source: { type: 'base64', media_type: 'image/png', data: 'iVBORw0KGgo=' } }]),
    )
  const block = (): Record<string, unknown> => {
    switch (r.below(9)) {
      case 0:
      case 1:
        return text()
      case 2:
        toolUses += 1
        return {
          type: 'tool_use',
          id: 'toolu_' + (n += 1),
          name: 'Bash',
          input: { command: randomText(r, n), edits: [{ new_string: randomText(r, n), replace_all: false, count: 2, note: null }] },
          caller: { type: 'direct' },
        }
      case 3:
        return { type: 'tool_result', tool_use_id: 'toolu_' + n, content: r.chance(0.5) ? randomText(r, (n += 1)) : resultParts(), ...(r.chance(0.3) ? { is_error: true } : {}) }
      case 4:
        return { type: 'tool_reference', tool_name: 'mcp__x__deferred' }
      case 5:
        return { type: 'redacted_thinking', data: 'EncryptedAnthropicThinking' }
      case 6:
        return { type: 'server_tool_use', id: 'srvtoolu_1', name: 'advisor', input: {} }
      case 7:
        return { type: 'thinking', thinking: 'plan the read', signature: 'sig' }
      default:
        return { type: 'document', source: { type: 'text', media_type: 'text/plain', data: randomText(r, (n += 1)) }, title: 'notes.txt', context: 'dropped' }
    }
  }
  const messages = Array.from({ length: 1 + r.below(6) }, () => ({
    role: r.pick(['user', 'assistant', 'user', 'assistant', 'system']),
    content: r.chance(0.3) ? randomText(r, (n += 1)) : Array.from({ length: 1 + r.below(4) }, block),
  }))
  const customTools: string[] = []
  const tools = Array.from({ length: r.below(5) }, (_, index) => {
    switch (r.below(4)) {
      case 0:
        return { type: 'advisor_20260301', name: 'advisor', model: 'claude-opus-5-5' }
      case 1:
        return { name: 'deferred_' + index, description: 'later', input_schema: { type: 'object' }, defer_loading: true }
      default: {
        const name = 'Tool' + index
        customTools.push(name)
        return {
          name,
          description: 'A tool',
          input_schema: { type: 'object', properties: { path: { type: 'string' } } },
          eager_input_streaming: true,
          ...(r.chance(0.3) ? { type: 'custom' } : {}),
          ...(r.chance(0.3) ? { cache_control: cache } : {}),
        }
      }
    }
  })
  const maxTokens = 1 + r.below(r.chance(0.5) ? 64_000 : 2_000_000)
  const system = r.chance(0.5)
    ? ATTRIBUTION + '\nYou are an agent. ' + randomText(r, (n += 1))
    : [{ type: 'text', text: ATTRIBUTION }, { type: 'text', text: randomText(r, (n += 1)), cache_control: cache }]
  const body: Record<string, unknown> = {
    model: 'route-mark',
    messages,
    system,
    tools,
    max_tokens: maxTokens,
    stream: true,
    metadata: { user_id: 'user_abc_account_def_session_ghi' },
    thinking: { type: 'adaptive' },
    context_management: { edits: [] },
    data_flow: { mode: 'x' },
    diagnostics: { id: 1 },
    output_config: { effort: 'high' },
    ...(r.chance(0.5) ? { thread: { type: 'create' } } : {}),
    x_extra: r.below(1000),
    ...(r.chance(0.5) ? { tool_choice: r.pick([{ type: 'auto' }, { type: 'tool', name: 'advisor' }, { type: 'tool', name: customTools[0] ?? 'none_left' }]) } : {}),
  }
  return { body, toolUses, customTools, maxTokens }
}

function engineHeaders(r: Random): Record<string, string> {
  const all: Record<string, string> = {
    authorization: 'Bearer ' + ENGINE + '1',
    'x-api-key': ENGINE + '2',
    'proxy-authorization': 'Basic ' + ENGINE + '3',
    cookie: 'session=' + ENGINE + '4',
    'anthropic-beta': 'context-management-2025-06-27,' + ENGINE + '5',
    'x-claude-code-session-id': ENGINE + '6',
    'user-agent': 'claude-cli/2.1.337 ' + ENGINE + '7',
    'x-stainless-os': ENGINE + '8',
  }
  return Object.fromEntries(Object.entries(all).filter(() => r.chance(0.7)).map(([name, value]) => [r.chance(0.5) ? name.toUpperCase() : name, value]))
}

test('property: a rewrite of a random body keeps only allowlisted fields and headers, redacts text, and clamps max_tokens', () => {
  const violations: string[] = []
  const routers = new Map(PROVIDERS.map((provider) => [provider, routerWith({})]))
  for (let seed = 1; seed <= 400; seed += 1) {
    const r = randomOf(seed)
    const provider = r.pick(PROVIDERS)
    const router = routers.get(provider)
    if (router === undefined) throw new Error('no router')
    const spec = CATALOG[provider]
    const isCount = r.chance(0.25) && spec.countsTokens
    const { body, toolUses, customTools, maxTokens } = randomBody(r)
    const fail = (what: string): void => {
      violations.push('seed ' + seed + ' (' + provider + '): ' + what)
    }
    const out = sent(router.rewrite(engineRequest(isCount ? '/v1/messages/count_tokens' : '/v1/messages', body, engineHeaders(r)), provider))

    if (out.url !== spec.base + (isCount ? '/v1/messages/count_tokens' : '/v1/messages')) fail('url ' + out.url)
    if (Object.keys(out.headers).sort().join() !== SENT_HEADERS.join()) fail('headers ' + Object.keys(out.headers).join())
    if (out.headers['authorization'] !== 'Bearer ' + KEY_OF[provider]) fail('authorization')
    if (Object.values(out.headers).some((value) => value.includes(ENGINE))) fail('an engine header value survived')
    if (out.init.compress !== undefined || out.init.auth !== undefined || out.init.redirect !== 'manual') fail('init ' + Object.keys(out.init).join())

    for (const key of Object.keys(out.body)) if (!SENT_KEYS.has(key)) fail('top-level key ' + key)
    walk(out.body, (key) => {
      if (NEVER_KEYS.has(key)) fail('key ' + key)
      if (key === 'cache_control' && !spec.keepsCacheControl) fail('cache_control')
    })
    const json = JSON.stringify(out.body)
    for (const secret of [...Object.values(KEYS), AWS_KEY, ENGINE, 'x-anthropic-billing-header']) if (json.includes(secret)) fail('text ' + secret)
    const sentBlocks = blocks(out.body)
    for (const item of sentBlocks) if (!BLOCK_TYPES.has(String(item['type']))) fail('block ' + String(item['type']))
    if (sentBlocks.filter((item) => item['type'] === 'tool_use').length !== toolUses) fail('a tool_use block was lost')
    const turns = Array.isArray(out.body['messages']) ? out.body['messages'] : []
    let previous = ''
    for (const turn of turns) {
      const role = typeof turn === 'object' && turn !== null && 'role' in turn ? String(turn.role) : ''
      const content = typeof turn === 'object' && turn !== null && 'content' in turn && Array.isArray(turn.content) ? turn.content : []
      if (role !== 'user' && role !== 'assistant') fail('role ' + role)
      if (role === previous) fail('two ' + role + ' turns in a row')
      if (content.length === 0) fail('an empty turn')
      const types = content.map((item: unknown) => (typeof item === 'object' && item !== null && 'type' in item ? String(item.type) : ''))
      const firstOther = types.findIndex((type: string) => type !== 'tool_result')
      if (role === 'user' && firstOther >= 0 && types.slice(firstOther).includes('tool_result')) fail('a tool_result follows other content')
      previous = role
    }
    const sentTools = Array.isArray(out.body['tools']) ? out.body['tools'] : []
    const toolNames = sentTools.map((tool: unknown) => (typeof tool === 'object' && tool !== null && 'name' in tool ? tool.name : undefined))
    if (toolNames.join() !== customTools.join()) fail('tools ' + toolNames.join() + ' vs ' + customTools.join())
    for (const tool of sentTools) if (typeof tool === 'object' && tool !== null && 'type' in tool) fail('a tool kept its type')
    if (out.body['model'] !== router.model(provider)) fail('model ' + String(out.body['model']))
    const limit = spec.models[0].maxOutput
    if (isCount ? 'max_tokens' in out.body : out.body['max_tokens'] !== Math.min(maxTokens, limit)) fail('max_tokens ' + String(out.body['max_tokens']))
  }
  expect(violations).toEqual([])
})

test('property: max_tokens never exceeds the model limit, for listed and unlisted model ids', () => {
  const violations: string[] = []
  for (let seed = 1; seed <= 300; seed += 1) {
    const r = randomOf(seed)
    const provider = r.pick(PROVIDERS)
    const listed = CATALOG[provider].models
    const isListed = r.chance(0.7)
    const id = isListed ? r.pick(listed).id : 'vendor/unlisted-' + r.below(100)
    const typed = r.chance(0.5) ? id.toUpperCase() : id
    const router = routerWith({ ['routes_' + provider + '_model']: typed })
    const limit = isListed ? (listed.find((model) => model.id === id)?.maxOutput ?? 0) : UNLISTED.maxOutput
    const asked = 1 + r.below(3_000_000)
    const out = sent(router.rewrite(engineRequest('/v1/messages', { model: 'mark', max_tokens: asked, messages: [{ role: 'user', content: 'hi' }] }), provider))
    const maxTokens = out.body['max_tokens']
    if (typeof maxTokens !== 'number' || maxTokens > limit || maxTokens !== Math.min(asked, limit)) violations.push('seed ' + seed + ': ' + String(maxTokens) + ' for ' + typed)
    if (out.body['model'] !== typed) violations.push('seed ' + seed + ': the model is ' + String(out.body['model']))
  }
  expect(violations).toEqual([])
})

test('count_tokens goes to a provider that has it, with a receipt saying so', () => {
  const result = routerWith({}).rewrite(engineRequest('/v1/messages/count_tokens', { model: 'mark', messages: [{ role: 'user', content: 'count me' }], tools: [] }), 'minimax')
  expect(result.kind === 'send' ? result.receipt : null).toBe('count_tokens goes to MiniMax')
  const out = sent(result)
  expect(out.url).toBe('https://api.minimax.io/anthropic/v1/messages/count_tokens')
  expect('max_tokens' in out.body || 'stream' in out.body).toBe(false)
})

test('count_tokens is estimated here where the provider has none, with a fixed receipt', () => {
  const router = routerWith({})
  const count = (content: string, extra: readonly unknown[] = []): Rewrite =>
    router.rewrite(engineRequest('/v1/messages/count_tokens', { model: 'mark', messages: [{ role: 'user', content: [{ type: 'text', text: content }, ...extra] }] }), 'zai')
  const tokens = (result: Rewrite): number => {
    if (result.kind !== 'answer') throw new Error('expected an answer, got ' + result.kind)
    expect(result.receipt).toBe('count_tokens is estimated here, because Z.ai has no count_tokens endpoint')
    expect(result.response.status).toBe(200)
    const answer = v.parse(v.strictObject({ input_tokens: v.number() }), JSON.parse(result.response.text))
    return answer.input_tokens
  }
  const short = tokens(count('a few words'))
  const long = tokens(count('a few words '.repeat(1000)))
  expect(short).toBeGreaterThan(0)
  // Three bytes per token errs high: 12,000 bytes of English is near 3,000 tokens.
  expect(long).toBeGreaterThanOrEqual(4000)
  const picture = { type: 'image', source: { type: 'base64', media_type: 'image/png', data: 'A'.repeat(3_000_000) } }
  const withPicture = tokens(count('a few words', [picture]))
  expect(withPicture - short).toBeGreaterThanOrEqual(1600)
  expect(withPicture - short).toBeLessThan(1700)
  for (const provider of PROVIDERS) {
    const result = routerWith({}).rewrite(engineRequest('/v1/messages/count_tokens', { model: 'm', messages: [] }), provider)
    expect(result.kind).toBe(CATALOG[provider].countsTokens ? 'send' : 'answer')
  }
})

test('estimateTokens counts an image once, whatever its size', () => {
  const image = (bytes: number) => ({ type: 'image', source: { type: 'base64', media_type: 'image/png', data: 'A'.repeat(bytes) } })
  expect(estimateTokens({ messages: [image(10)] })).toBe(estimateTokens({ messages: [image(10_000_000)] }))
})

test('a refused rewrite names its cause and quotes nothing of the body', () => {
  const router = routerWith({})
  const reason = (result: Rewrite): string => (result.kind === 'refuse' ? result.reason : 'not refused: ' + result.kind)
  const ok = { model: 'm', max_tokens: 10, messages: [{ role: 'user', content: 'hi' }] }
  expect(reason(routerWith({ zai_key: '' }).rewrite(engineRequest('/v1/messages', ok), 'zai'))).toBe('no Z.ai key is set; run /modpack keys, or set ZAI_API_KEY and approve it in /config (Keys · approved variables)')
  expect(reason(router.rewrite({ url: 'https://api.anthropic.com/v1/messages', init: { method: 'GET' } }, 'zai'))).toBe('routing sends only POST requests')
  expect(reason(router.rewrite(engineRequest('/v1/models', ok), 'zai'))).toBe('routing sends only /v1/messages and its count_tokens')
  expect(reason(router.rewrite({ url: 'https://api.anthropic.com/v1/messages', init: { method: 'POST', body: { base64: 'AAAA' } } }, 'zai'))).toBe('the request body is not text')
  expect(reason(router.rewrite({ url: 'https://api.anthropic.com/v1/messages', init: { method: 'POST', body: '{not json' } }, 'zai'))).toBe('the request body is not JSON')
  expect(reason(router.rewrite(engineRequest('/v1/messages', { model: 'm', max_tokens: 10 }), 'zai'))).toBe('the request body is not a Messages request (at messages)')
  expect(reason(router.rewrite(engineRequest('/v1/messages', { ...ok, max_tokens: 0, stream: true }), 'zai'))).toBe('the request asks for no output (max_tokens 0)')
  const leaky = reason(router.rewrite(engineRequest('/v1/messages', { ...ok, messages: [{ role: 'secret ' + AWS_KEY, content: 'hi' }] }), 'zai'))
  expect(leaky).toBe('the request body is not a Messages request (at messages.0.role)')
  expect(reason(router.rewrite(engineRequest('/v1/messages', { model: 'm', messages: [] }), 'zai'))).toBe('the request has no max_tokens')
})

test('a request for no output, which the engine sends on the mark as a routed agent ends, gets an empty reply here and no receipt', () => {
  const asked = { model: 'MiniMax-M4', max_tokens: 0, system: 'Review the work.', messages: [{ role: 'user', content: 'hi' }], safeguards: [{ type: 'x' }] }
  const result = routerWith({}).rewrite(engineRequest('/v1/messages', asked), 'minimax')
  if (result.kind !== 'answer') throw new Error('expected an answer, got ' + result.kind)
  expect(result.receipt).toBe(null)
  expect([result.response.status, result.response.ok]).toEqual([200, true])
  expect(JSON.parse(result.response.text)).toEqual({
    id: 'msg_cc_modpack_no_output',
    type: 'message',
    role: 'assistant',
    model: 'MiniMax-M4',
    content: [],
    stop_reason: 'max_tokens',
    stop_sequence: null,
    usage: { input_tokens: 0, output_tokens: 0 },
  })
})

test('a request that continues a Message Threads conversation is never sent', () => {
  const router = routerWith({})
  const turn = { model: 'm', max_tokens: 10, messages: [{ role: 'user', content: [{ type: 'tool_result', tool_use_id: 'toolu_9', content: 'x' }] }] }
  const reason = 'the request continues a Message Threads conversation, which MiniMax does not keep'
  expect(router.rewrite(engineRequest('/v1/messages', { ...turn, thread: { type: 'continue', previous_message_id: 'msg_1' } }), 'minimax')).toEqual({ kind: 'continued', reason })
  expect(router.rewrite(engineRequest('/v1/messages', { ...turn, previous_message_id: 'msg_1' }), 'minimax')).toEqual({ kind: 'continued', reason })
  expect(router.rewrite(engineRequest('/v1/messages', { ...turn, thread: { type: 'create' } }), 'minimax').kind).toBe('send')
})

test('a closed outbound gate refuses the rewrite and fails the completion, and sends nothing', async () => {
  const outbound = new Outbound(KEYS)
  outbound.maskWith(() => {
    throw new Error('masking is reopening')
  })
  const router = routerWith({ ask_model: true }, outbound)
  const result = router.rewrite(engineRequest('/v1/messages', { model: 'm', max_tokens: 10, messages: [{ role: 'user', content: 'hi' }] }), 'deepseek')
  expect(result).toEqual({ kind: 'refuse', reason: 'not sent: masking is reopening' })
  let calls = 0
  const fetch: Fetch = async () => {
    calls += 1
    return { status: 200, ok: true, headers: {}, text: '' }
  }
  expect(await router.complete(fetch, 'deepseek', { prompt: 'hi' })).toEqual({ kind: 'failed', reason: 'not sent: masking is reopening' })
  expect(calls).toBe(0)
})

test('the routed model gets its tuning text once, at the end of the system prompt', () => {
  const router = routerWith({})
  const tuning = tuningText(router.model('moonshot'), 'auto')
  if (tuning === null) throw new Error('the Moonshot default has no tuning text')
  const system = (value: unknown): unknown =>
    sent(router.rewrite(engineRequest('/v1/messages', { model: 'm', max_tokens: 10, system: value, messages: [{ role: 'user', content: 'hi' }] }), 'moonshot')).body['system']
  expect(system('Be brief.')).toBe('Be brief.\n\n' + tuning)
  expect(system('Be brief.\n\n' + tuning)).toBe('Be brief.\n\n' + tuning)
  expect(system([{ type: 'text', text: 'Be brief.', cache_control: cache }])).toEqual([{ type: 'text', text: 'Be brief.' }, { type: 'text', text: tuning }])
  expect(system(undefined)).toBe(tuning)
  expect(system(ATTRIBUTION + '\nBe brief.')).toBe('Be brief.\n\n' + tuning)
})

test('OpenRouter keeps cache_control on text, tool_result, tool and system blocks, ttl included; others drop it', () => {
  const hour = { type: 'ephemeral', ttl: '1h' }
  const body = {
    model: 'm',
    max_tokens: 10,
    system: [{ type: 'text', text: 'Be brief.', cache_control: hour }],
    tools: [{ name: 'Read', input_schema: { type: 'object' }, cache_control: cache }],
    messages: [
      { role: 'user', content: [{ type: 'text', text: 'hi', cache_control: hour }] },
      { role: 'assistant', content: [{ type: 'tool_use', id: 'toolu_1', name: 'Read', input: {} }] },
      { role: 'user', content: [{ type: 'tool_result', tool_use_id: 'toolu_1', content: 'x', cache_control: { type: 'ephemeral', scope: 'dropped' } }] },
    ],
  }
  const out = sent(routerWith({}).rewrite(engineRequest('/v1/messages', body), 'openrouter')).body
  const system = out['system']
  expect(Array.isArray(system) ? system[0] : null).toEqual({ type: 'text', text: 'Be brief.', cache_control: hour })
  expect(out['tools']).toEqual([{ name: 'Read', input_schema: { type: 'object' }, cache_control: cache }])
  expect(blocks(out).filter((item) => 'cache_control' in item).map((item) => item['cache_control'])).toEqual([hour, cache])
  const elsewhere = JSON.stringify(sent(routerWith({}).rewrite(engineRequest('/v1/messages', body), 'moonshot')).body)
  expect(elsewhere.includes('cache_control')).toBe(false)
})

test('known blocks keep their fields; dropped parts leave no empty message or empty tool_result list', () => {
  const body = {
    model: 'm',
    max_tokens: 10,
    messages: [
      { role: 'user', content: [{ type: 'image', source: { type: 'base64', media_type: 'image/png', data: 'AAAA' } }] },
      { role: 'assistant', content: [{ type: 'thinking', thinking: 't', signature: 's' }, { type: 'tool_use', id: 'toolu_1', name: 'ToolSearch', input: { query: 'x' } }] },
      { role: 'user', content: [{ type: 'tool_result', tool_use_id: 'toolu_1', content: [{ type: 'tool_reference', tool_name: 'mcp__x__y' }] }] },
      { role: 'assistant', content: [{ type: 'server_tool_use', id: 'srv', name: 'advisor', input: {} }] },
      { role: 'user', content: [{ type: 'tool_result', tool_use_id: 'toolu_2', content: 'done', is_error: false }] },
    ],
  }
  expect(sent(routerWith({}).rewrite(engineRequest('/v1/messages', body), 'deepseek')).body['messages']).toEqual([
    { role: 'user', content: [{ type: 'image', source: { type: 'base64', media_type: 'image/png', data: 'AAAA' } }] },
    { role: 'assistant', content: [{ type: 'thinking', thinking: 't', signature: 's' }, { type: 'tool_use', id: 'toolu_1', name: 'ToolSearch', input: { query: 'x' } }] },
    {
      role: 'user',
      content: [
        { type: 'tool_result', tool_use_id: 'toolu_1' },
        { type: 'tool_result', tool_use_id: 'toolu_2', content: 'done', is_error: false },
      ],
    },
  ])
})

test('a system turn becomes user text marked as a reminder, and turns alternate with tool results first', () => {
  const body = {
    model: 'm',
    max_tokens: 10,
    messages: [
      { role: 'user', content: 'Read the note.' },
      { role: 'system', content: [{ type: 'text', text: '# Environment' }] },
      { role: 'assistant', content: [{ type: 'tool_use', id: 'toolu_1', name: 'Read', input: {} }] },
      { role: 'system', content: 'Mind the budget.' },
      { role: 'user', content: [{ type: 'tool_result', tool_use_id: 'toolu_1', content: 'note' }] },
    ],
  }
  expect(sent(routerWith({}).rewrite(engineRequest('/v1/messages', body), 'zai')).body['messages']).toEqual([
    {
      role: 'user',
      content: [
        { type: 'text', text: 'Read the note.' },
        { type: 'text', text: '<system-reminder>\n# Environment\n</system-reminder>' },
      ],
    },
    { role: 'assistant', content: [{ type: 'tool_use', id: 'toolu_1', name: 'Read', input: {} }] },
    {
      role: 'user',
      content: [
        { type: 'tool_result', tool_use_id: 'toolu_1', content: 'note' },
        { type: 'text', text: '<system-reminder>\nMind the budget.\n</system-reminder>' },
      ],
    },
  ])
})

/** A fake provider: records each call and answers with the given response. */
function provider(response: HttpResponse | Error): { readonly fetch: Fetch; readonly calls: { url: string; init: HttpInit }[] } {
  const calls: { url: string; init: HttpInit }[] = []
  return {
    calls,
    fetch: async (url, init) => {
      calls.push({ url, init })
      if (response instanceof Error) throw response
      return response
    },
  }
}

const reply = (status: number, body: unknown): HttpResponse => ({ status, ok: status >= 200 && status < 300, headers: {}, text: typeof body === 'string' ? body : JSON.stringify(body) })

test('complete sends one redacted Messages call and resolves the text, the model and the token counts', async () => {
  const fake = provider(
    reply(200, {
      model: 'deepseek-v4-pro',
      content: [{ type: 'thinking', thinking: 'hm' }, { type: 'text', text: 'Use ' }, { type: 'text', text: 'a map.' }],
      usage: { input_tokens: 12, output_tokens: 5, cache_read_input_tokens: 0 },
      stop_reason: 'end_turn',
    }),
  )
  const result = await routerWith({ ask_model: true }).complete(fake.fetch, 'deepseek', { prompt: 'Is ' + KEYS.deepseek_key + ' or ' + AWS_KEY + ' safe?', system: 'Answer in one line.' })
  expect(result).toEqual({ kind: 'completed', text: 'Use a map.', model: 'deepseek-v4-pro', usage: { inputTokens: 12, outputTokens: 5 } })
  expect(fake.calls).toHaveLength(1)
  const call = fake.calls[0]
  if (call === undefined) throw new Error('no call')
  expect(call.url).toBe('https://api.deepseek.com/anthropic/v1/messages')
  expect(call.init.method).toBe('POST')
  expect(call.init.redirect).toBe('manual')
  expect(call.init.timeoutMs).toBe(120_000)
  expect(Object.keys(call.init.headers ?? {}).sort()).toEqual(SENT_HEADERS)
  expect(call.init.headers?.['authorization']).toBe('Bearer ' + KEYS.deepseek_key)
  expect(call.init.headers?.['user-agent']).toMatch(/^cc-modpack\/\d+\.\d+\.\d+$/)
  expect(JSON.parse(String(call.init.body))).toEqual({
    model: 'deepseek-v4-pro',
    max_tokens: 32_000,
    system: 'Answer in one line.',
    messages: [{ role: 'user', content: 'Is ⟦SECRET:DEEPSEEK_KEY:REDACTED⟧ or ⟦SECRET:AWS_ACCESS_KEY:REDACTED⟧ safe?' }],
  })
})

test("a tool call's input passes the outbound gate at every depth, and its other values stay", () => {
  const input = { command: 'echo ' + AWS_KEY, edits: [{ new_string: 'key=' + KEYS.deepseek_key, replace_all: false, count: 2, note: null }] }
  const body = {
    model: 'route-mark',
    max_tokens: 100,
    messages: [
      { role: 'user', content: 'go' },
      { role: 'assistant', content: [{ type: 'thinking', thinking: 'run it', signature: 's' }, { type: 'tool_use', id: 'toolu_1', name: 'Bash', input }] },
      { role: 'user', content: [{ type: 'tool_result', tool_use_id: 'toolu_1', content: 'done' }] },
    ],
  }
  const messages = sent(routerWith({}).rewrite(engineRequest('/v1/messages', body), 'minimax')).body['messages']
  expect(Array.isArray(messages) ? messages[1] : null).toEqual({
    role: 'assistant',
    content: [
      { type: 'thinking', thinking: 'run it', signature: 's' },
      {
        type: 'tool_use',
        id: 'toolu_1',
        name: 'Bash',
        input: { command: 'echo ⟦SECRET:AWS_ACCESS_KEY:REDACTED⟧', edits: [{ new_string: 'key=⟦SECRET:DEEPSEEK_KEY:REDACTED⟧', replace_all: false, count: 2, note: null }] },
      },
    ],
  })
})

test('complete clamps max_tokens and the timeout, and uses the configured model', async () => {
  const fake = provider(reply(200, { model: 'x', content: [{ type: 'text', text: 'ok' }], usage: { input_tokens: 1, output_tokens: 1 } }))
  await routerWith({ ask_model: true, routes_zai_model: 'glm-5.3' }).complete(fake.fetch, 'zai', { prompt: 'q', maxTokens: 10_000_000, timeoutMs: 10_000_000 })
  const call = fake.calls[0]
  if (call === undefined) throw new Error('no call')
  expect(call.init.timeoutMs).toBe(600_000)
  expect(JSON.parse(String(call.init.body))).toMatchObject({ model: 'glm-5.3', max_tokens: 128_000 })
})

test('complete fails with the cause, and never throws', async () => {
  const router = routerWith({ ask_model: true })
  const failure = async (response: HttpResponse | Error, route: Provider = 'minimax'): Promise<unknown> => router.complete(provider(response).fetch, route, { prompt: 'q' })
  expect(await failure(reply(401, { type: 'error', error: { type: 'authentication_error', message: 'invalid key ' + KEYS.minimax_key } }))).toEqual({
    kind: 'failed',
    reason: 'MiniMax answered 401: invalid key ⟦SECRET:MINIMAX_KEY:REDACTED⟧',
  })
  expect(await failure(reply(302, ''))).toEqual({ kind: 'failed', reason: 'MiniMax answered 302: a redirect, not followed' })
  expect(await failure(reply(503, '<html>busy</html>'))).toEqual({ kind: 'failed', reason: 'MiniMax answered 503: <html>busy</html>' })
  expect(await failure(new Error('timed out after 120000 ms')))
    .toEqual({ kind: 'failed', reason: 'could not reach MiniMax: timed out after 120000 ms' })
  expect(await failure(reply(200, 'not json'))).toEqual({ kind: 'failed', reason: 'MiniMax answered with a body that is not a Messages response' })
  expect(await failure(reply(200, { model: 'm', content: [{ type: 'thinking', thinking: 'long' }], usage: { input_tokens: 1, output_tokens: 9 }, stop_reason: 'max_tokens' })))
    .toEqual({ kind: 'failed', reason: 'MiniMax answered with no text (stop reason: max_tokens)' })
  const keyless = provider(new Error('must not be called'))
  expect(await routerWith({ ask_model: true, openrouter_key: '' }).complete(keyless.fetch, 'openrouter', { prompt: 'q' }))
    .toEqual({ kind: 'failed', reason: 'no OpenRouter key is set; run /modpack keys, or set OPENROUTER_API_KEY and approve it in /config (Keys · approved variables)' })
  expect(keyless.calls).toHaveLength(0)
})

test('routes exist only while Ask model or Subagent routing is on', () => {
  const outbound = new Outbound({})
  expect(routerFor(parse({}).config, outbound, new EnvKeys([], null))).toBeNull()
  expect(routerFor(parse({ stop_gate: true, loop_guard: true }).config, outbound, new EnvKeys([], null))).toBeNull()
  expect(routerFor(parse({ ask_model: true }).config, outbound, new EnvKeys([], null))?.model('zai')).toBe('glm-5.4')
  expect(routerFor(parse({ subagent_routing: true, routes_zai_model: 'glm-5.3' }).config, outbound, new EnvKeys([], null))?.model('zai')).toBe('glm-5.3')
})

const Count = v.pipe(v.number(), v.integer(), v.minValue(1))
const Model = v.pipe(
  v.strictObject({ id: v.pipe(v.string(), v.regex(/^[A-Za-z0-9][A-Za-z0-9._:/@+-]{0,127}$/)), contextWindow: Count, maxOutput: Count }),
  v.check((model) => model.maxOutput <= model.contextWindow, 'maxOutput exceeds contextWindow'),
)
const Spec = v.strictObject({
  name: v.pipe(v.string(), v.nonEmpty()),
  base: v.pipe(v.string(), v.url(), v.startsWith('https://'), v.check((base) => !base.endsWith('/'), 'base ends with /')),
  countsTokens: v.boolean(),
  keepsCacheControl: v.boolean(),
  models: v.pipe(
    v.array(Model),
    v.nonEmpty(),
    v.check((models) => new Set(models.map((model) => model.id.toLowerCase())).size === models.length, 'a model id is listed twice'),
  ),
})
const Catalog = v.strictObject({ minimax: Spec, moonshot: Spec, zai: Spec, deepseek: Spec, openrouter: Spec })

test('the catalog parses, and each listed model id is one the options take', () => {
  const result = v.safeParse(Catalog, CATALOG)
  expect(result.success ? [] : result.issues.map((issue) => issue.message)).toEqual([])
  for (const provider of PROVIDERS) {
    for (const model of CATALOG[provider].models) expect(parse({ ['routes_' + provider + '_model']: model.id }).issues).toEqual([])
  }
})
