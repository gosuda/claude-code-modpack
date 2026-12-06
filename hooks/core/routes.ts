// Routes: the provider catalog, one Messages call for Ask model (complete),
// and the rewrite of an engine request for Subagent routing (rewrite).
//
// Each provider is reached through its Anthropic-format (Messages API)
// endpoint, with a Bearer key. The catalog was read from the providers'
// public docs on 2026-12-05:
//   MiniMax    https://platform.minimax.io/docs/api-reference/text-anthropic-api
//                (endpoint, models, Bearer key, count_tokens)
//              https://platform.minimax.io/docs/guides/models-intro (context windows)
//              https://platform.minimax.io/docs/api-reference/anthropic-api-compatible-cache
//                (caching is automatic; no cache_control)
//   Moonshot   https://platform.kimi.ai/docs/api/messages.md
//                (endpoint, models, Bearer key; cache_control only at the top level)
//              https://platform.kimi.ai/docs/pricing/chat.md (context windows)
//   Z.ai       https://docs.z.ai/scenario-example/develop-tools/claude (endpoint)
//              https://docs.z.ai/guides/llm/glm-5.4.md, https://docs.z.ai/guides/llm/glm-5.3.md (limits)
//              https://docs.z.ai/guides/capabilities/cache.md (caching is automatic)
//   DeepSeek   https://api-docs.deepseek.com/guides/anthropic_api
//                (endpoint, Bearer or x-api-key, models; cache_control ignored)
//              https://api-docs.deepseek.com/quick_start/pricing (limits)
//   OpenRouter https://openrouter.ai/docs/api/api-reference/anthropic-messages/create-a-message.md
//                (endpoint; cache_control on blocks and at the top level)
//              https://openrouter.ai/docs/guides/guides/claude-code-integration (Bearer key)
//              https://openrouter.ai/api/v1/models (openai/gpt-5.6-terra limits)
//
// MiniMax and Moonshot state no output limit. Their models get 128,000, the
// lowest limit any provider here documents, until a live run shows theirs.
// Where a page says "1M" or "128K", the catalog takes the lower reading.
// Only MiniMax documents a count_tokens endpoint, and only OpenRouter uses
// per-block cache_control; the others cache on their own or ignore it.

import type { HttpInit, HttpResponse } from 'claude-code'
import * as v from '../vendor/valibot/index.mjs'
import { tuningText } from '../features/model-tuning.lib'
import type { ModpackConfig, Provider, Routes, Secret } from './config'
import { KEY_VARIABLES, ROUTE_KEY_FIELDS, type EnvKeys } from './key-variable'
import { PLUGIN, VERSION } from './features'
import type { Outbound } from './outbound'
import { oneLine } from './receipts'

/** One model a provider serves, with the most tokens it reads and writes per request. */
export type ModelSpec = { readonly id: string; readonly contextWindow: number; readonly maxOutput: number }

export type ProviderSpec = {
  readonly name: string
  /** The Anthropic-format base URL: requests go to <base>/v1/messages. */
  readonly base: string
  /** Whether <base>/v1/messages/count_tokens exists. */
  readonly countsTokens: boolean
  /** Whether per-block cache_control markers are sent. Elsewhere they are dropped. */
  readonly keepsCacheControl: boolean
  /** The first model is the route's default. */
  readonly models: readonly [ModelSpec, ...ModelSpec[]]
}

const NOT_STATED = 128_000

export const CATALOG: { readonly [P in Provider]: ProviderSpec } = {
  minimax: {
    name: 'MiniMax',
    base: 'https://api.minimax.io/anthropic',
    countsTokens: true,
    keepsCacheControl: false,
    models: [
      { id: 'MiniMax-M4', contextWindow: 1_000_000, maxOutput: NOT_STATED },
      { id: 'MiniMax-M3.1-Flash', contextWindow: 1_000_000, maxOutput: NOT_STATED },
      { id: 'MiniMax-M3', contextWindow: 1_000_000, maxOutput: NOT_STATED },
    ],
  },
  moonshot: {
    name: 'Moonshot',
    base: 'https://api.moonshot.ai/anthropic',
    countsTokens: false,
    keepsCacheControl: false,
    models: [
      { id: 'kimi-k3.1-pro', contextWindow: 1_048_576, maxOutput: NOT_STATED },
      { id: 'kimi-k3.1-pro-highspeed', contextWindow: 1_048_576, maxOutput: NOT_STATED },
      { id: 'kimi-k3', contextWindow: 1_048_576, maxOutput: NOT_STATED },
    ],
  },
  zai: {
    name: 'Z.ai',
    base: 'https://api.z.ai/api/anthropic',
    countsTokens: false,
    keepsCacheControl: false,
    models: [
      { id: 'glm-5.4', contextWindow: 1_000_000, maxOutput: 128_000 },
      { id: 'glm-5.3', contextWindow: 1_000_000, maxOutput: 128_000 },
    ],
  },
  deepseek: {
    name: 'DeepSeek',
    base: 'https://api.deepseek.com/anthropic',
    countsTokens: false,
    keepsCacheControl: false,
    models: [
      { id: 'deepseek-v4-pro', contextWindow: 1_000_000, maxOutput: 384_000 },
      { id: 'deepseek-flash', contextWindow: 1_000_000, maxOutput: 384_000 },
    ],
  },
  openrouter: {
    name: 'OpenRouter',
    base: 'https://openrouter.ai/api',
    countsTokens: false,
    keepsCacheControl: true,
    models: [{ id: 'openai/gpt-5.6-terra', contextWindow: 1_050_000, maxOutput: 128_000 }],
  },
}

/** The limits of a model id the catalog does not list: small enough that a model's own limit is unlikely to be lower. */
export const UNLISTED: Omit<ModelSpec, 'id'> = { contextWindow: 128_000, maxOutput: 32_000 }

/** The images an estimate counts at Anthropic's ceiling for one picture, about 1,600 tokens. */
const IMAGE_TOKENS = 1_600
const ASK_MAX_TOKENS = 32_000
const ASK_TIMEOUT_MS = 120_000
const MAX_TIMEOUT_MS = 600_000
const USER_AGENT = PLUGIN + '/' + VERSION

/** $.http.fetch as a function. A hook passes (url, init) => $.http.fetch(url, init), since validate refuses $.http as a value. */
export type Fetch = (url: string, init: HttpInit) => Promise<HttpResponse>

/** An engine request as http.fetch hears it. */
export type EngineRequest = { readonly url: string; readonly init?: HttpInit }

/** One question for complete. maxTokens is clamped to the model's limit; timeoutMs to 1 ms … 10 min. */
export type Ask = { readonly prompt: string; readonly system?: string; readonly maxTokens?: number; readonly timeoutMs?: number }

export type Usage = { readonly inputTokens: number; readonly outputTokens: number }

/** What complete resolves. A failure carries its cause; nothing went to Claude in its place. */
export type Completion =
  | { readonly kind: 'completed'; readonly text: string; readonly model: string; readonly usage: Usage }
  | { readonly kind: 'failed'; readonly reason: string }

/**
 * What rewrite makes of an engine request:
 * - send: the provider's request, to pass to next in place of the engine's;
 * - answer: a reply made here, to return without a send: a count_tokens
 *   estimate, or an empty reply to a request that asks for no output;
 * - refuse: the cause, for a { deny }. The caller never sends the request to Claude instead.
 * - continued: the engine continued a conversation that Message Threads keep
 *   on Anthropic's server, so the body holds only the turns since the last
 *   answer, and no provider may get it. The caller refuses it and names its fix.
 *
 * receipt says, for count_tokens, which way it went; an empty reply leaves
 * none. It is fixed per provider and way, so a feature can hand it to
 * fellBack on every call.
 */
export type Rewrite =
  | { readonly kind: 'send'; readonly url: string; readonly init: HttpInit; readonly receipt: string | null }
  | { readonly kind: 'answer'; readonly response: HttpResponse; readonly receipt: string | null }
  | { readonly kind: 'refuse'; readonly reason: string }
  | { readonly kind: 'continued'; readonly reason: string }

type Route =
  | { readonly kind: 'ready'; readonly spec: ProviderSpec; readonly model: string; readonly limits: Omit<ModelSpec, 'id'>; readonly key: string }
  | { readonly kind: 'failed'; readonly reason: string }

type Endpoint = 'messages' | 'count_tokens'

// The engine body, read from an allowlist: v.object keeps only the keys it
// names, so metadata, thinking, context_management, data_flow, diagnostics,
// output_config, thread, each tool's eager_input_streaming and defer_loading,
// and every field not named here never leave. A block or tool that does not parse is dropped.
const Cache = v.object({ type: v.literal('ephemeral'), ttl: v.optional(v.picklist(['5m', '1h'])) })
const cached = { cache_control: v.optional(v.unknown()) }
const Base64 = v.object({ type: v.literal('base64'), media_type: v.string(), data: v.string() })
const Url = v.object({ type: v.literal('url'), url: v.string() })
const PlainText = v.object({ type: v.literal('text'), media_type: v.string(), data: v.string() })
const Text = v.object({ type: v.literal('text'), text: v.string(), ...cached })
const Image = v.object({ type: v.literal('image'), source: v.variant('type', [Base64, Url]), ...cached })
const Document = v.object({ type: v.literal('document'), source: v.variant('type', [Base64, PlainText, Url]), title: v.optional(v.string()), ...cached })
const ResultPart = v.variant('type', [Text, Image, Document])
const Block = v.variant('type', [
  Text,
  Image,
  Document,
  v.object({ type: v.literal('tool_use'), id: v.string(), name: v.string(), input: v.record(v.string(), v.unknown()), ...cached }),
  v.object({
    type: v.literal('tool_result'),
    tool_use_id: v.string(),
    content: v.optional(v.union([v.string(), v.array(v.unknown())])),
    is_error: v.optional(v.boolean()),
    ...cached,
  }),
  v.object({ type: v.literal('thinking'), thinking: v.string(), signature: v.optional(v.string()) }),
])
// A tool with a type other than custom is a server tool (the advisor, web search): it is dropped.
const Tool = v.object({
  name: v.string(),
  description: v.optional(v.string()),
  input_schema: v.record(v.string(), v.unknown()),
  type: v.optional(v.string()),
  defer_loading: v.optional(v.boolean()),
  ...cached,
})
const parallel = { disable_parallel_tool_use: v.optional(v.boolean()) }
const ToolChoice = v.variant('type', [
  v.object({ type: v.picklist(['auto', 'any', 'none']), ...parallel }),
  v.object({ type: v.literal('tool'), name: v.string(), ...parallel }),
])
const Body = v.object({
  model: v.string(),
  messages: v.array(v.object({ role: v.picklist(['user', 'assistant', 'system']), content: v.union([v.string(), v.array(v.unknown())]) })),
  system: v.optional(v.union([v.string(), v.array(v.unknown())])),
  tools: v.optional(v.array(v.unknown())),
  tool_choice: v.optional(v.unknown()),
  max_tokens: v.optional(v.pipe(v.number(), v.integer(), v.minValue(0))),
  stream: v.optional(v.boolean()),
})
// Claude Code 2.1.337 keeps a conversation on Anthropic's server: after the first
// request ({ thread: { type: 'create' } }) it sends only the new turns, with
// { thread: { type: 'continue' } } or a top-level previous_message_id (seen live).
const Continues = v.union([v.object({ thread: v.object({ type: v.literal('continue') }) }), v.object({ previous_message_id: v.string() })])

// A provider's answer.
const Answer = v.object({
  model: v.string(),
  content: v.array(v.unknown()),
  usage: v.object({ input_tokens: v.number(), output_tokens: v.number() }),
  stop_reason: v.optional(v.nullable(v.string())),
})
const ProviderError = v.object({ error: v.object({ message: v.string() }) })

type Cache = v.InferOutput<typeof Cache>
type Sanitize = { readonly keepsCache: boolean; readonly redact: (text: string) => string }

function marker(raw: unknown, keepsCache: boolean): { readonly cache_control?: Cache } {
  if (!keepsCache || raw === undefined) return {}
  const parsed = v.safeParse(Cache, raw)
  return parsed.success ? { cache_control: parsed.output } : {}
}

/** A value with each string in it through the gate, at any depth. Keys, numbers, booleans and null stay as they are. */
function redactValue(value: unknown, redact: (text: string) => string): unknown {
  if (typeof value === 'string') return redact(value)
  if (Array.isArray(value)) return value.map((item: unknown) => redactValue(item, redact))
  if (typeof value === 'object' && value !== null) return Object.fromEntries(Object.entries(value).map(([key, item]) => [key, redactValue(item, redact)]))
  return value
}

function resultPart(raw: unknown, how: Sanitize) {
  const parsed = v.safeParse(ResultPart, raw)
  return parsed.success ? textual(parsed.output, how) : null
}

function textual(block: v.InferOutput<typeof ResultPart>, how: Sanitize) {
  switch (block.type) {
    case 'text':
      return { type: block.type, text: how.redact(block.text), ...marker(block.cache_control, how.keepsCache) }
    case 'image':
      return { type: block.type, source: block.source, ...marker(block.cache_control, how.keepsCache) }
    case 'document': {
      const source = block.source.type === 'text' ? { ...block.source, data: how.redact(block.source.data) } : block.source
      const title = block.title === undefined ? {} : { title: how.redact(block.title) }
      return { type: block.type, source, ...title, ...marker(block.cache_control, how.keepsCache) }
    }
    default: {
      const unknownBlock: never = block
      return unknownBlock
    }
  }
}

function block(raw: unknown, how: Sanitize) {
  const parsed = v.safeParse(Block, raw)
  if (!parsed.success) return null
  const b = parsed.output
  switch (b.type) {
    case 'text':
    case 'image':
    case 'document':
      return textual(b, how)
    case 'tool_use': {
      // A call's input leaves too, so each string in it passes the gate. A thinking block stays as it is: its signature covers its text.
      const input = Object.fromEntries(Object.entries(b.input).map(([key, item]) => [key, redactValue(item, how.redact)]))
      return { type: b.type, id: b.id, name: b.name, input, ...marker(b.cache_control, how.keepsCache) }
    }
    case 'tool_result': {
      const content = typeof b.content === 'string' ? how.redact(b.content) : (b.content ?? []).flatMap((part) => resultPart(part, how) ?? [])
      return {
        type: b.type,
        tool_use_id: b.tool_use_id,
        // A part the allowlist drops, such as a tool_reference, can leave the list empty: it is left out.
        ...(content.length === 0 && typeof content !== 'string' ? {} : { content }),
        ...(b.is_error === undefined ? {} : { is_error: b.is_error }),
        ...marker(b.cache_control, how.keepsCache),
      }
    }
    case 'thinking':
      return { type: b.type, thinking: b.thinking, ...(b.signature === undefined ? {} : { signature: b.signature }) }
    default: {
      const unknownBlock: never = b
      return unknownBlock
    }
  }
}

type SentBlock = NonNullable<ReturnType<typeof block>>
type SentMessage = { readonly role: 'user' | 'assistant'; readonly content: readonly SentBlock[] }

const isResult = (item: SentBlock): boolean => item.type === 'tool_result'

/**
 * The turns a third-party Messages API takes: user and assistant, alternating.
 * Claude Code sends system turns between them (seen live on 2.1.337); each
 * becomes user text marked as a system reminder. A turn whose every block was
 * dropped is left out, a turn that follows one of its own role joins it, and
 * a user turn's tool results lead, as the Messages API asks.
 */
function messages(body: v.InferOutput<typeof Body>, how: Sanitize): readonly SentMessage[] {
  const sent: SentMessage[] = []
  for (const { role, content } of body.messages) {
    const blocks: readonly SentBlock[] =
      typeof content === 'string' ? (content === '' ? [] : [{ type: 'text', text: how.redact(content) }]) : content.flatMap((raw) => block(raw, how) ?? [])
    const kept = role === 'system' ? blocks.map((item) => (item.type === 'text' ? { ...item, text: '<system-reminder>\n' + item.text + '\n</system-reminder>' } : item)) : blocks
    const turn = role === 'system' ? 'user' : role
    const last = sent.at(-1)
    if (kept.length === 0) continue
    if (last?.role === turn) sent[sent.length - 1] = { role: turn, content: [...last.content, ...kept] }
    else sent.push({ role: turn, content: kept })
  }
  return sent.map((turn) => (turn.role === 'user' ? { role: turn.role, content: [...turn.content.filter(isResult), ...turn.content.filter((item) => !isResult(item))] } : turn))
}

// Claude Code's attribution line carries Anthropic request and prompt ids, which are no third party's business.
const ATTRIBUTION = /^x-anthropic-billing-header:.*(?:\r?\n|$)/gm

/** The system prompt without the attribution line, with the routed model's tuning text added once at its end. */
function system(raw: string | readonly unknown[] | undefined, tuning: string | null, how: Sanitize) {
  const clean = (text: string): string => how.redact(text.replace(ATTRIBUTION, ''))
  if (raw === undefined) return tuning ?? undefined
  if (typeof raw === 'string') {
    const text = clean(raw)
    return tuning === null || text.includes(tuning) ? text : text + '\n\n' + tuning
  }
  const blocks = raw.flatMap((item) => {
    const parsed = v.safeParse(Text, item)
    const text = parsed.success ? clean(parsed.output.text) : ''
    return text === '' || !parsed.success ? [] : [{ type: parsed.output.type, text, ...marker(parsed.output.cache_control, how.keepsCache) }]
  })
  if (tuning === null || blocks.some((item) => item.text.includes(tuning))) return blocks.length === 0 ? undefined : blocks
  return [...blocks, { type: 'text' as const, text: tuning }]
}

function tools(raw: readonly unknown[] | undefined, keepsCache: boolean) {
  return (raw ?? []).flatMap((item) => {
    const parsed = v.safeParse(Tool, item)
    if (!parsed.success) return []
    const tool = parsed.output
    // A deferred tool is loaded by Anthropic's tool search, which a third party does not run.
    if ((tool.type !== undefined && tool.type !== 'custom') || tool.defer_loading === true) return []
    return [
      {
        name: tool.name,
        ...(tool.description === undefined ? {} : { description: tool.description }),
        input_schema: tool.input_schema,
        ...marker(tool.cache_control, keepsCache),
      },
    ]
  })
}

/** tool_choice, kept only while the tool it can force survives. */
function toolChoice(raw: unknown, names: readonly string[]) {
  if (raw === undefined || names.length === 0) return {}
  const parsed = v.safeParse(ToolChoice, raw)
  if (!parsed.success) return {}
  return parsed.output.type === 'tool' && !names.includes(parsed.output.name) ? {} : { tool_choice: parsed.output }
}

/** The body the provider gets: the allowlisted fields, its model, its max_tokens limit and the tuning text. */
function providerBody(body: v.InferOutput<typeof Body>, route: Extract<Route, { kind: 'ready' }>, endpoint: Endpoint, how: Sanitize) {
  const sentTools = tools(body.tools, how.keepsCache)
  const prompt = system(body.system, tuningText(route.model, 'auto'), how)
  const shared = {
    model: route.model,
    messages: messages(body, how),
    ...(prompt === undefined ? {} : { system: prompt }),
    ...(sentTools.length === 0 ? {} : { tools: sentTools }),
    ...toolChoice(body.tool_choice, sentTools.map((tool) => tool.name)),
  }
  switch (endpoint) {
    case 'count_tokens':
      return shared
    case 'messages':
      return {
        ...shared,
        max_tokens: Math.min(body.max_tokens ?? route.limits.maxOutput, route.limits.maxOutput),
        ...(body.stream === undefined ? {} : { stream: body.stream }),
      }
    default: {
      const unknownEndpoint: never = endpoint
      return unknownEndpoint
    }
  }
}

/** The headers of every request to a provider: no header of the engine's, so none of its credentials. */
function headers(key: string): Record<string, string> {
  return {
    'content-type': 'application/json',
    'anthropic-version': '2023-06-01',
    authorization: 'Bearer ' + key,
    'user-agent': USER_AGENT,
  }
}

function endpointUrl(spec: ProviderSpec, endpoint: Endpoint): string {
  return spec.base + (endpoint === 'messages' ? '/v1/messages' : '/v1/messages/count_tokens')
}

function endpointOf(url: string): Endpoint | null {
  let path: string
  try {
    path = new URL(url).pathname.replace(/\/+$/, '')
  } catch {
    return null
  }
  if (path.endsWith('/v1/messages')) return 'messages'
  if (path.endsWith('/v1/messages/count_tokens')) return 'count_tokens'
  return null
}

const utf8 = new TextEncoder()

/** The reply to a request for no output: a Messages response with no content, cut at max_tokens. */
function noOutput(model: string): HttpResponse {
  const reply = { id: 'msg_cc_modpack_no_output', type: 'message', role: 'assistant', model, content: [], stop_reason: 'max_tokens', stop_sequence: null, usage: { input_tokens: 0, output_tokens: 0 } }
  return { status: 200, ok: true, headers: { 'content-type': 'application/json' }, text: JSON.stringify(reply) }
}

/**
 * An input-token estimate that errs high, so a context-window check that
 * relies on it compacts early rather than overflows: three UTF-8 bytes of the
 * body's JSON per token (English runs near four), and each image at about
 * 1,600 tokens instead of its encoded bytes.
 */
export function estimateTokens(body: unknown): number {
  let images = 0
  const json = JSON.stringify(body, (key, value: unknown) => {
    const isImage = typeof value === 'object' && value !== null && 'type' in value && value.type === 'image'
    if (!isImage) return value
    images += 1
    return null
  })
  return Math.ceil(utf8.encode(json).length / 3) + images * IMAGE_TOKENS
}

/** A whole number from 1 to max; the fallback when the value is not one. */
function clamp(value: number | undefined, fallback: number, max: number): number {
  return Math.min(value !== undefined && Number.isInteger(value) && value >= 1 ? value : fallback, max)
}

function failed(reason: string): { readonly kind: 'failed'; readonly reason: string } {
  return { kind: 'failed', reason }
}

/**
 * The routes of one load: each provider's model and key from the options,
 * the catalog, and this load's outbound gate. Message, system and tool_result
 * text passes through outbound.redact as it is sent; whole bodies do not,
 * since redaction runs near 4 MB/s once a key is set.
 */
export class Router {
  readonly #routes: Routes
  readonly #outbound: Outbound
  readonly #env: EnvKeys

  constructor(routes: Routes, outbound: Outbound, env: EnvKeys) {
    this.#routes = routes
    this.#outbound = outbound
    this.#env = env
  }

  /** A provider's key: its own variable's once that gave one, else its key field's. */
  key(provider: Provider): Secret | null {
    return this.#env.key(ROUTE_KEY_FIELDS[provider]) ?? this.#routes[provider].key
  }

  /** The model id a provider's route uses: its setting, else the catalog's default. */
  model(provider: Provider): string {
    return this.#routes[provider].model ?? CATALOG[provider].models[0].id
  }

  /** One Messages call to a provider. Resolves a completion or a failure with its cause; never throws. */
  async complete(fetch: Fetch, provider: Provider, ask: Ask): Promise<Completion> {
    const route = this.#route(provider)
    if (route.kind === 'failed') return route
    let body: string
    try {
      const prompt = this.#outbound.redact(ask.prompt)
      const instructions = ask.system === undefined ? {} : { system: this.#outbound.redact(ask.system) }
      const maxTokens = clamp(ask.maxTokens, ASK_MAX_TOKENS, route.limits.maxOutput)
      body = JSON.stringify({ model: route.model, max_tokens: maxTokens, ...instructions, messages: [{ role: 'user', content: prompt }] })
    } catch (error) {
      return failed('not sent: ' + oneLine(error))
    }
    const timeoutMs = clamp(ask.timeoutMs, ASK_TIMEOUT_MS, MAX_TIMEOUT_MS)
    let response: HttpResponse
    try {
      response = await fetch(endpointUrl(route.spec, 'messages'), { method: 'POST', headers: headers(route.key), body, redirect: 'manual', timeoutMs })
    } catch (error) {
      return failed('could not reach ' + route.spec.name + ': ' + this.#quote(error))
    }
    return this.#answer(route.spec, response)
  }

  /**
   * The provider's request for an engine request to /v1/messages or
   * /v1/messages/count_tokens, or a local count_tokens answer, or the cause to
   * refuse it with. The engine's model id, the route mark, is replaced by the
   * route's model.
   */
  rewrite(request: EngineRequest, provider: Provider): Rewrite {
    const route = this.#route(provider)
    if (route.kind === 'failed') return { kind: 'refuse', reason: route.reason }
    const endpoint = endpointOf(request.url)
    if (endpoint === null) return { kind: 'refuse', reason: 'routing sends only /v1/messages and its count_tokens' }
    if ((request.init?.method ?? 'GET').toUpperCase() !== 'POST') return { kind: 'refuse', reason: 'routing sends only POST requests' }
    const raw = request.init?.body
    if (typeof raw !== 'string') return { kind: 'refuse', reason: 'the request body is not text' }
    let json: unknown
    try {
      json = JSON.parse(raw)
    } catch {
      return { kind: 'refuse', reason: 'the request body is not JSON' }
    }
    if (v.is(Continues, json)) return { kind: 'continued', reason: 'the request continues a Message Threads conversation, which ' + route.spec.name + ' does not keep' }
    const parsed = v.safeParse(Body, json)
    if (!parsed.success) {
      // The path alone: an issue's message can quote the body.
      const at = (parsed.issues[0].path ?? []).map((item) => String(item.key)).join('.')
      return { kind: 'refuse', reason: 'the request body is not a Messages request' + (at === '' ? '' : ' (at ' + at + ')') }
    }
    if (endpoint === 'messages' && parsed.output.max_tokens === undefined) return { kind: 'refuse', reason: 'the request has no max_tokens' }
    // Seen live as a routed agent ends: a request on the mark with max_tokens 0, no
    // stream and a safeguards field, which asks Anthropic's server to review the agent's
    // work for auto mode. No provider runs that review, so it gets an empty reply here
    // and leaves no receipt; Claude Code then checks the work itself (seen live).
    if (endpoint === 'messages' && parsed.output.max_tokens === 0) {
      return parsed.output.stream === true
        ? { kind: 'refuse', reason: 'the request asks for no output (max_tokens 0)' }
        : { kind: 'answer', response: noOutput(parsed.output.model), receipt: null }
    }
    let sent: ReturnType<typeof providerBody>
    try {
      sent = providerBody(parsed.output, route, endpoint, {
        keepsCache: route.spec.keepsCacheControl,
        redact: (text) => this.#outbound.redact(text),
      })
    } catch (error) {
      return { kind: 'refuse', reason: 'not sent: ' + oneLine(error) }
    }
    if (endpoint === 'count_tokens' && !route.spec.countsTokens) {
      return {
        kind: 'answer',
        response: { status: 200, ok: true, headers: { 'content-type': 'application/json' }, text: JSON.stringify({ input_tokens: estimateTokens(sent) }) },
        receipt: 'count_tokens is estimated here, because ' + route.spec.name + ' has no count_tokens endpoint',
      }
    }
    return {
      kind: 'send',
      url: endpointUrl(route.spec, endpoint),
      init: { method: 'POST', headers: headers(route.key), body: JSON.stringify(sent), redirect: 'manual' },
      receipt: endpoint === 'count_tokens' ? 'count_tokens goes to ' + route.spec.name : null,
    }
  }

  #route(provider: Provider): Route {
    const spec = CATALOG[provider]
    const key = this.key(provider)
    if (key === null) return failed('no ' + spec.name + ' key is set; run /modpack keys, or set ' + KEY_VARIABLES[ROUTE_KEY_FIELDS[provider]])
    const model = this.model(provider)
    const listed = spec.models.find((item) => item.id.toLowerCase() === model.toLowerCase())
    return { kind: 'ready', spec, model, limits: listed ?? UNLISTED, key: key.reveal() }
  }

  #answer(spec: ProviderSpec, response: HttpResponse): Completion {
    let json: unknown = null
    try {
      json = JSON.parse(response.text)
    } catch {
      // Read below as a body that is not JSON.
    }
    if (!response.ok) {
      const error = v.safeParse(ProviderError, json)
      const detail = error.success ? error.output.error.message : response.status >= 300 && response.status < 400 ? 'a redirect, not followed' : response.text
      return failed(spec.name + ' answered ' + response.status + ': ' + this.#quote(detail))
    }
    const answer = v.safeParse(Answer, json)
    if (!answer.success) return failed(spec.name + ' answered with a body that is not a Messages response')
    const text = answer.output.content.flatMap((item) => {
      const part = v.safeParse(Text, item)
      return part.success ? [part.output.text] : []
    })
    if (text.length === 0) return failed(spec.name + ' answered with no text (stop reason: ' + (answer.output.stop_reason ?? 'none') + ')')
    const { input_tokens: inputTokens, output_tokens: outputTokens } = answer.output.usage
    return { kind: 'completed', text: text.join(''), model: answer.output.model, usage: { inputTokens, outputTokens } }
  }

  /** A provider's own words, one line, through the outbound gate, since a provider can echo the key it was sent. */
  #quote(value: unknown): string {
    try {
      return this.#outbound.redact(oneLine(value))
    } catch {
      return 'its message was withheld, because the outbound gate is closed'
    }
  }
}

/** This load's routes, made only while Ask model or Subagent routing is on. Both read the same provider settings. */
export function routerFor(config: ModpackConfig, outbound: Outbound, env: EnvKeys): Router | null {
  const routes = config.ask_model.enabled ? config.ask_model.routes : config.subagent_routing.enabled ? config.subagent_routing.routes : null
  return routes === null ? null : new Router(routes, outbound, env)
}
