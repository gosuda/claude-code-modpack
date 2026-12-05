import type { EngineInterface, HttpResponse, On } from 'claude-code'
import type { Provider } from '../core/config'
import type { Enabled, FeatureContext } from '../core/install'
import type { Outbound } from '../core/outbound'
import { oneLine } from '../core/receipts'
import { CATALOG, type EngineRequest, type Router } from '../core/routes'
import { inheritsMark, MESSAGES_URL, providerOf, routingTable, targetOf, type Table } from './subagent-routing.lib'

type Refusal = { readonly deny: string }
type Answered = { readonly value: HttpResponse; readonly deny?: undefined } | Refusal
/** What the request hook reads of the engine: the main loop's model. */
type Session = { readonly session: { readonly model: () => Promise<string> } }
/** The rest of the http.fetch chain, as the request hook uses it. */
type Chain = { (e: EngineRequest): Promise<Answered>; readonly origin: { readonly plugin: string } }

/** What the request hook works with: this load's table and routes, its receipts and its outbound gate. */
export type Routing = { readonly table: Table; readonly router: Router; readonly fellBack: (note: string) => void; readonly outbound: Outbound }

const refusal = (reason: string): Refusal => ({ deny: 'Refused by Subagent routing: ' + reason })

/** What lets a continued conversation be routed: a session that never turned Message Threads on. */
const CONTINUE_FIX = 'restart Claude Code with Subagent routing on, so the session starts with Message Threads off'

/**
 * Turns Message Threads off for the session while some agent type is routed.
 * With them on, Claude Code sends an agent's requests after its first as
 * continues that carry only the new turns, and no provider holds the rest
 * (docs/spikes.md S2). Claude Code decides once per session, at its first
 * request (read from its code), so this set takes effect at session start.
 * At a reload that switches routing on in a session that has already
 * threaded, it comes too late: such a continue is refused with CONTINUE_FIX.
 * A refused set leaves a receipt; routing still runs in a session whose
 * threads are off for another reason.
 */
export async function startSubagentRouting(
  $: EngineInterface,
  settings: Enabled<'subagent_routing'>,
  fellBack: (reason: string) => void,
  note: (text: string) => void,
): Promise<void> {
  const routes = [settings.explore, settings.plan, settings.general, ...settings.extra.map((entry) => entry.route)]
  if (routes.every((route) => route === 'claude')) return
  let refused: string | undefined
  try {
    refused = (await $.env.set('CLAUDE_CODE_TETHER_LIVE', '0')).deny
  } catch (error) {
    refused = oneLine(error)
  }
  if (refused === undefined) note('Message Threads are off for this session, so each request sends the whole conversation')
  else fellBack('Message Threads stay as they were, because CLAUDE_CODE_TETHER_LIVE was not set: ' + refused)
}

/**
 * Sends the agents of the types you route to their provider.
 *
 * agent.spawn sets a routed agent's model to its route's model id, the mark.
 * The engine then sends every request of that agent with that id (docs/spikes.md
 * S2a), and the http.fetch hook sends each such request to the provider. Both
 * events are the engine's own, so this works the same with Code Mode on or off.
 *
 * An agent a routed agent starts would inherit its mark. One whose own type is
 * not routed runs on the main loop's model instead: the parent model of the
 * last spawn made on the main loop, else what $.session.model() says.
 */
export function installSubagentRouting(on: On, settings: Enabled<'subagent_routing'>, fellBack: (note: string) => void, ctx: FeatureContext): void {
  const router = ctx.routes
  if (router === undefined) throw new Error('the provider routes are missing')
  const table = routingTable(settings, (provider) => router.model(provider))
  for (const problem of table.problems) fellBack(problem)
  const routing: Routing = { table, router, fellBack, outbound: ctx.outbound }

  let mainModel: string | null = null
  on('agent.spawn', async ($, e, next) => {
    if (e.parentAgentId === undefined && !table.marks.has(e.parentModel)) mainModel = e.parentModel
    const target = targetOf(table, e)
    if (target === null) return inheritsMark(table, e) ? next({ ...e, model: mainModel ?? (await $.session.model()) }) : next(e)
    if (target.kind === 'refused') return refusal(target.reason)
    const started = await next({ ...e, model: target.mark })
    if (started.deny === undefined && started.model !== target.mark) {
      fellBack(`${e.subagentType} agents run on ${started.model}, not on ${CATALOG[target.provider].name}: the engine did not keep the model id ${target.mark}`)
    }
    return started
  }).catch(($, e, next) =>
    next.called || (targetOf(table, e) === null && !inheritsMark(table, e)) ? next(e) : refusal('the routing check failed, so the agent was not started'),
  )

  // The kit raises no engine request, so the hook's body is a named function a test calls as the chain would.
  on('http.fetch', { url: MESSAGES_URL }, ($, e, next) => routeRequest(routing, $, e, next)).catch(($, e, next) => routeCaught(routing, $, e, next))
}

/**
 * The http.fetch hook. An engine request whose body names a mark goes
 * through the routes' rewrite to its provider, and the provider's answer
 * streams back as it comes. Any other request goes on untouched. A request
 * that cannot be routed is refused with its cause; it never goes to Claude
 * instead.
 */
export async function routeRequest(routing: Routing, $: Session, e: EngineRequest, next: Chain): Promise<Answered> {
  const { router, fellBack } = routing
  const provider = routedBy(routing, next, e)
  if (provider === null) return next(e)
  // A main loop set to a mark sends requests no hook can tell from a routed agent's: none is touched.
  const main = await $.session.model()
  if (main.toLowerCase() === router.model(provider).toLowerCase()) {
    fellBack(`the main loop runs on ${main}, the ${CATALOG[provider].name} route's model id, so no request naming it is routed`)
    return next(e)
  }
  const rewritten = router.rewrite(e, provider)
  switch (rewritten.kind) {
    case 'send': {
      if (rewritten.receipt !== null) fellBack(rewritten.receipt)
      try {
        return checked(routing, provider, await next({ url: rewritten.url, init: rewritten.init }))
      } catch (error) {
        return unreachable(routing, provider, error)
      }
    }
    case 'answer':
      if (rewritten.receipt !== null) fellBack(rewritten.receipt)
      return { value: rewritten.response }
    case 'refuse':
      return refuse(routing, rewritten.reason)
    case 'continued':
      return refuse(routing, rewritten.reason + '; ' + CONTINUE_FIX)
    default: {
      const unknownKind: never = rewritten
      return unknownKind
    }
  }
}

/** The hook's catch: a failed hook never lets a routed request through to Claude. Once it sent, the replay is the provider's answer. */
export async function routeCaught(routing: Routing, $: Session, e: EngineRequest, next: Chain & { readonly called: boolean }): Promise<Answered> {
  const provider = routedBy(routing, next, e)
  if (provider === null) return next(e)
  if (!next.called) return refuse(routing, 'the routing check failed, so the request was not sent')
  try {
    return checked(routing, provider, await next(e))
  } catch (error) {
    return unreachable(routing, provider, error)
  }
}

function routedBy(routing: Routing, next: Chain, e: EngineRequest): Provider | null {
  return next.origin.plugin === 'engine' ? providerOf(routing.table, e.init?.body) : null
}

function refuse(routing: Routing, reason: string): Refusal {
  routing.fellBack(reason)
  return refusal(reason)
}

/** A provider's answer that is not a 2xx is refused, since the engine would read its status as Claude's. */
function checked(routing: Routing, provider: Provider, answered: Answered): Answered {
  if (answered.deny !== undefined) return refuse(routing, answered.deny)
  if (!answered.value.ok) return refuse(routing, CATALOG[provider].name + ' answered HTTP ' + answered.value.status)
  return answered
}

/** A send that rejected: its message, one line, through the outbound gate, since it can quote what was sent. */
function unreachable(routing: Routing, provider: Provider, error: unknown): Refusal {
  let detail: string
  try {
    detail = routing.outbound.redact(oneLine(error))
  } catch {
    detail = 'its message was withheld, because the outbound gate is closed'
  }
  return refuse(routing, 'could not reach ' + CATALOG[provider].name + ': ' + detail)
}
