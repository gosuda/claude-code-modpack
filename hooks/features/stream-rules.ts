import type { EngineInterface, On } from 'claude-code'
import type { Enabled, FeatureContext } from '../core/install'
import { oneLine } from '../core/receipts'
import { applies, type Rule } from '../core/rules.lib'
import { loadRules } from '../core/rules'
import {
  asksToInterruptProse,
  callPaths,
  callReminder,
  callText,
  CHECKED_TOOLS,
  gapOf,
  match,
  MAX_PROSE,
  pathCandidates,
  patternRules,
  ProseWatch,
  proseReminder,
  refusal,
  refusesCalls,
  Repeats,
  shownPath,
  type Claim,
  type Hit,
  type ProseHit,
} from './stream-rules.lib'

/** The agent types by loop id, as $.agent.list() names them, read once per id; null for an id it does not name. */
type Agents = Map<string, string | null>
const MAX_AGENT_IDS = 256

/**
 * Checks the model's tool calls and prose against the pattern rules in the
 * rule folders (core/rules.ts).
 *
 * A tool call is checked whole, as it is about to run. A rule that interrupts
 * refuses it with the rule's text; one that does not adds the text to the
 * call's result. The tool.call hook matches each tool but Code Mode's REPL
 * and Poll and Priority review's review_submit (CHECKED_TOOLS), so under Code
 * Mode it hears each call a script makes under its own name, and checks it as
 * with Code Mode off (docs/spikes.md S1): a refusal becomes the script's
 * thrown error, and a reminder its context. A plugin's own call on $ is not
 * the model's output and goes unchecked; calls in agents a plugin spawned
 * are checked.
 *
 * Prose is never interrupted, since a step retried after an abort does not
 * carry a reminder (docs/spikes.md S3). The turn.step generator passes each
 * chunk on as it comes and keeps the response's text, and its reasoning when a
 * rule reads it. Once the response is whole, a reminder for each rule it
 * matched goes as a row the loop's next request carries.
 *
 * What a rule fired stays with this load: a reload of the module starts each
 * rule afresh. Nothing leaves the machine but what the model is sent, so
 * `ctx.outbound` has nothing to gate. A failed check lets the call or the
 * reply go on and leaves a receipt.
 */
export function installStreamRules(on: On, settings: Enabled<'stream_rules'>, fellBack: (note: string) => void, ctx: FeatureContext): void {
  const { rules } = ctx
  if (rules === undefined) throw new Error('no rule book was set up for this load')
  const repeats = new Repeats()
  const agents: Agents = new Map()

  on('tool.call', { tool: CHECKED_TOOLS }, async ($, e, next) => {
    // A plugin's own call on $, such as /omfg's confirm dialog (an AskUserQuestion), is not the model's output.
    if (next.origin.pluginId !== undefined) return next(e)
    const set = patternRules((await loadRules($, rules)).rules)
    if (set.length === 0) return next(e)
    const root = await rootOf($, fellBack)
    const paths = pathCandidates(callPaths(e), root)
    const agent = await agentOf($, agents, set, e.agentId, fellBack)
    const text = callText(e.tool, e)
    const hits: Hit[] = []
    for (const rule of set) {
      if (!applies(rule, { source: 'tool', tool: e.tool, paths, agent })) continue
      const found = match(rule, text)
      if (found !== null) hits.push({ rule, excerpt: found })
    }
    if (hits.length === 0) return next(e)

    // Every rule that fires is named in what the model reads; a refusal carries the reminders too.
    const refusing: Hit[] = []
    const fired: { readonly hit: Hit; readonly claim: Claim }[] = []
    for (const hit of hits) {
      const refuses = refusesCalls(hit.rule, settings.interruptMode)
      const claim = repeats.claim(e.agentId, hit.rule.name, gapOf(hit.rule, settings.repeatMode, settings.repeatGap), refuses ? 'refuse' : 'remind')
      if (claim.kind === 'skip') continue
      if (refuses) refusing.push(hit)
      fired.push({ hit, claim })
    }
    const shown = fired.map(({ hit }) => ({ name: hit.rule.name, path: shownPath(hit.rule.path, root), excerpt: hit.excerpt, body: hit.rule.body }))
    if (refusing.length > 0) return { deny: refusal(e.tool, shown) }
    if (fired.length === 0) return next(e)
    const result = await next(e)
    if (result.deny !== undefined) {
      // Refused beneath: the reminder cannot ride it, so the rules stay due.
      for (const { claim } of fired) repeats.release(claim)
      return result
    }
    return { ...result, context: [...(result.context ?? []), callReminder(e.tool, callPaths(e), shown)] }
  }).catch(($, e, next) => {
    // A check that fails never blocks: the call runs, or keeps the result it had.
    fellBack('a tool call went unchecked: ' + oneLine(next.error.message ?? next.error.kind))
    return next(e)
  })

  // validate takes one unmatched turn.step hook per module: this one matches every model, so another feature may hold it.
  on('turn.step', { model: /^/ }, async function* ($, e, next) {
    repeats.begin(e.agentId)
    const set = patternRules((await loadRules($, rules)).rules)
    const made = set.length === 0 ? null : new ProseWatch(set, await agentOf($, agents, set, e.agentId, fellBack))
    let watch = made?.isWatching === true ? made : null
    const stream = next(e)
    for await (const chunk of stream) {
      // A fault in the reading stops the reading, never the stream: the hook's catch would ask for the stream again.
      if (watch !== null) {
        try {
          watch.see(chunk)
        } catch (error) {
          watch = null
          fellBack('a reply went unchecked: ' + oneLine(error))
        }
      }
      yield chunk
    }
    const result = await stream.result
    // A response that never came (an error, an interrupt) or a refusal has nothing to remind of.
    if (watch !== null && result.stopReason !== null && result.stopReason !== 'refusal') {
      await remind($, watch, e.agentId, settings, repeats, fellBack).catch((error: unknown) => fellBack('a reply went unchecked: ' + oneLine(error)))
    }
    return result
  }).catch(async function* ($, e, next) {
    fellBack('a reply went unchecked: ' + oneLine(next.error.message ?? next.error.kind))
    return yield* next(e)
  })
}

/** Sends the reminder for each rule the response's prose matched that is due, as a row the loop's next request carries. */
async function remind(
  $: EngineInterface,
  watch: ProseWatch,
  agentId: string | undefined,
  settings: Enabled<'stream_rules'>,
  repeats: Repeats,
  fellBack: (note: string) => void,
): Promise<void> {
  if (watch.isCut) fellBack('a reply block longer than ' + MAX_PROSE / 1024 + ' KiB was read only in part')
  const fired: { readonly hit: ProseHit; readonly claim: Claim }[] = []
  for (const hit of watch.hits()) {
    const claim = repeats.claim(agentId, hit.rule.name, gapOf(hit.rule, settings.repeatMode, settings.repeatGap), 'prose')
    if (claim.kind === 'fire') fired.push({ hit, claim })
  }
  if (fired.length === 0) return
  if (fired.some(({ hit }) => asksToInterruptProse(hit.rule))) {
    fellBack('a rule asks to interrupt replies; a reply is never interrupted, so the rule reminded the model instead')
  }
  const root = await rootOf($, fellBack)
  const text = proseReminder(fired.map(({ hit }) => ({ name: hit.rule.name, path: shownPath(hit.rule.path, root), excerpt: hit.excerpt, body: hit.rule.body, source: hit.source })))
  const stored = await $.session.append({ message: { type: 'user', name: 'cc-modpack.rule', content: [{ type: 'text', text }] }, ...(agentId === undefined ? {} : { agentId }) }).catch((error: unknown) => ({ deny: oneLine(error) }))
  if (stored.deny === undefined) return
  for (const { claim } of fired) repeats.release(claim)
  fellBack('a rule reminder did not reach the model: ' + stored.deny)
}

/** The project root, or null when it cannot be read; then path globs see each path only as the call gave it. */
async function rootOf($: EngineInterface, fellBack: (note: string) => void): Promise<string | null> {
  try {
    return await $.session.root()
  } catch (error) {
    fellBack('the project root could not be read, so path globs saw paths only as given: ' + oneLine(error))
    return null
  }
}

/**
 * The loop's agent as rules name agents: "main", or the subagent's type. It
 * asks $.agent.list() only while a rule names agents, once per loop. A loop
 * the list does not name (a workflow agent, an engine fork) is "", which an
 * agent glob matches only when it matches any name.
 */
async function agentOf($: EngineInterface, agents: Agents, set: readonly Rule[], agentId: string | undefined, fellBack: (note: string) => void): Promise<string> {
  if (agentId === undefined) return 'main'
  if (!set.some((rule) => rule.agentGlobs.length > 0)) return ''
  const known = agents.get(agentId)
  if (known !== undefined) return known ?? ''
  // Ids pile up over a long session; reading the list again costs one call.
  if (agents.size > MAX_AGENT_IDS) agents.clear()
  try {
    for (const info of await $.agent.list()) agents.set(info.id, info.type)
  } catch (error) {
    fellBack('the agent list could not be read, so rules that name agents skipped a subagent: ' + oneLine(error))
    return ''
  }
  const type = agents.get(agentId) ?? null
  agents.set(agentId, type)
  return type ?? ''
}

