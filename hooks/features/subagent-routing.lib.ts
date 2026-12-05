import * as v from '../vendor/valibot/index.mjs'
import type { Provider, Route, Settings } from '../core/config'
import { CATALOG } from '../core/routes'

// Pure logic of Subagent routing: which agent types go to which provider, and
// which engine requests carry a route's mark. The wiring is subagent-routing.ts.

/** Where one agent type's agents go: a provider, under its mark, or a refusal that names the setting to fix. */
export type Target =
  | { readonly kind: 'routed'; readonly provider: Provider; readonly mark: string }
  | { readonly kind: 'refused'; readonly reason: string }

/**
 * One load's routing. An agent type `types` does not list stays on Claude.
 * A mark is the model id of a provider some route uses: set at agent.spawn,
 * it reaches every request that agent sends (docs/spikes.md S2a), so `marks`
 * tells a routed agent's requests from all others.
 */
export type Table = {
  /** By agent type in lower case, since types match case-insensitively. */
  readonly types: ReadonlyMap<string, Target>
  readonly marks: ReadonlyMap<string, Provider>
  /** Why a route cannot run, one line each. */
  readonly problems: readonly string[]
}

/** What agent.spawn says about an agent, as far as routing reads it. */
export type Spawn = { readonly subagentType: string; readonly fork: boolean; readonly resume?: unknown; readonly workflow?: unknown }

// A resolved Claude model id. The main loop runs on one, so such a mark would route its requests too.
const CLAUDE_ID = /^claude-/i

/**
 * The routing table for the route settings. `modelOf` gives a provider's
 * model id, its mark. A mark two providers share, or one that names a Claude
 * model, cannot tell requests apart: each route to such a provider is refused.
 */
export function routingTable(settings: Pick<Settings['subagent_routing'], 'explore' | 'plan' | 'general' | 'extra'>, modelOf: (provider: Provider) => string): Table {
  const wanted: readonly (readonly [string, Route])[] = [
    ['Explore', settings.explore],
    ['Plan', settings.plan],
    ['general-purpose', settings.general],
    ...settings.extra.map((entry) => [entry.agentType, entry.route] as const),
  ]
  const owners = new Map<string, Provider[]>()
  for (const [, route] of wanted) {
    if (route === 'claude') continue
    const mark = modelOf(route)
    const providers = owners.get(mark) ?? []
    if (!providers.includes(route)) owners.set(mark, [...providers, route])
  }
  const marks = new Map<string, Provider>()
  const refusals = new Map<Provider, string>()
  for (const [mark, providers] of owners) {
    const [only, ...others] = providers
    if (only === undefined) continue
    if (others.length > 0) {
      const names = providers.map((provider) => CATALOG[provider].name).join(' and ')
      for (const provider of providers) refusals.set(provider, `${names} use the same model id ${mark}, so their requests cannot be told apart; set another model for one in /config`)
    } else if (CLAUDE_ID.test(mark)) {
      refusals.set(only, `the ${CATALOG[only].name} model id ${mark} names a Claude model, which the main loop may run on; set another in /config`)
    } else {
      marks.set(mark, only)
    }
  }
  const types = new Map<string, Target>()
  for (const [agentType, route] of wanted) {
    if (route === 'claude') continue
    const reason = refusals.get(route)
    types.set(agentType.toLowerCase(), reason === undefined ? { kind: 'routed', provider: route, mark: modelOf(route) } : { kind: 'refused', reason })
  }
  return { types, marks, problems: [...new Set(refusals.values())] }
}

/**
 * Where a spawn goes, or null to leave it alone: a type no route names, a fork
 * (it inherits its parent's model), a resume (its model is fixed) or a
 * workflow agent.
 */
export function targetOf(table: Table, spawn: Spawn): Target | null {
  if (spawn.fork || spawn.resume !== undefined || spawn.workflow !== undefined) return null
  return table.types.get(spawn.subagentType.toLowerCase()) ?? null
}

/**
 * Whether a spawn would start on its parent's mark: an agent with no model of
 * its own, started inside a routed agent. Left alone, it runs on that route
 * whatever its own type's route says. A fork keeps its parent's model on
 * purpose, and a resume or a workflow agent is left alone, as in targetOf.
 */
export function inheritsMark(table: Table, spawn: Spawn & { readonly model?: string; readonly parentModel: string }): boolean {
  if (spawn.fork || spawn.resume !== undefined || spawn.workflow !== undefined || spawn.model !== undefined) return false
  return table.marks.has(spawn.parentModel)
}

/** The URLs routing reads: /v1/messages and its count_tokens, under any base path (a proxy's, say). */
export const MESSAGES_URL: RegExp = /\/v1\/messages(?:\/count_tokens)?\/?(?:[?#]|$)/

const Model = v.object({ model: v.string() })

/**
 * The provider of a request body whose top-level model is a mark, or null.
 * Never throws.
 *
 * A body that does not hold a mark as a JSON string is passed over unparsed:
 * the main loop's requests, which are most of them, name none. The parse then
 * decides, since a tool call's input can hold a mark too.
 */
export function providerOf(table: Table, body: unknown): Provider | null {
  if (typeof body !== 'string') return null
  if (![...table.marks.keys()].some((mark) => body.includes(JSON.stringify(mark)))) return null
  let json: unknown
  try {
    json = JSON.parse(body)
  } catch {
    return null
  }
  const parsed = v.safeParse(Model, json)
  return parsed.success ? (table.marks.get(parsed.output.model) ?? null) : null
}
