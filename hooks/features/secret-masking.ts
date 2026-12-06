import type { EngineInterface, On, PromptComposeSection, ToolCallResult } from 'claude-code'
import { PLUGIN } from '../core/features'
import type { Enabled, FeatureContext, OwnKey } from '../core/install'
import { readEnvKeys, type EnvKeys } from '../core/key-variable'
import { oneLine } from '../core/receipts'
import {
  FILE_TOOLS,
  Masker,
  RESULT_TOOLS,
  SETTABLE_NAMES,
  cutRecords,
  detectors,
  holdsPlaceholder,
  keyFromStore,
  keyRecord,
  keptNames,
  maskBlocks,
  maskRecord,
  masksDoor,
  namesFromKept,
  namesIn,
  newKey,
  recordHoldsSecret,
  references,
  refusal,
  restoreCall,
  restoredFields,
  toolResultIds,
  withExports,
  withEnvKeys,
  withheldBlocks,
  type Binding,
  type Detector,
} from './secret-masking.lib'

const STORE_KEY = 'secret-masking-key'
// validate lists every $.state key a module spells, so the reference is literals.
const NAMES = { plugin: 'cc-modpack', key: 'secret-names' } as const
const NOT_CHECKED = 'Secret masking could not check the secret names in this call, so it did not run.'
// A refusal in place of a call whose result may have come back unmasked: whether it ran is not known, so it covers both.
const UNCHECKED = 'Secret masking could not check this call or what it returned, so it refused it.'
// A marked call whose result row never comes (one cut short, say) is never taken back, so the marks are capped.
const MAX_CUT = 256
const SECTION: PromptComposeSection = {
  id: PLUGIN + ':secret-masking',
  text: [
    'Secret masking is on. A name of the form $CCMP_<KIND>_<n> or $CCMP_<n> stands for a secret that the ' + PLUGIN + ' plugin hid from you. An environment variable of that name holds the value.',
    '- In a shell command, use the name as a variable: unquoted or in double quotes, never in single quotes.',
    '- In file content, write the name as it is. The plugin writes the value into the file, so a file can never hold the name itself.',
    "- If a call is refused because a name holds no secret, read the secret's source again to get a name that works.",
    '- When a test or an example needs a fake key or token, do not type one: the plugin masks a typed one like a real secret. Have the test generate a random one when it runs, or write the file with a throwaway script that generates it. A redaction marker of the form ⟦SECRET:…⟧ in content you write is refused too.',
  ].join('\n'),
  scope: 'session',
}

// Each new agent's task ends with this line, since prompt.compose reaches the main loop alone.
const AGENT_NOTE =
  'Secret masking is on: a name of the form $CCMP_<KIND>_<n> or $CCMP_<n> stands for a secret that the ' + PLUGIN + ' plugin hid from you, and an environment variable of that name holds the value. Use it in a shell command as a variable (never in single quotes) and in file content as it is; it is no mistake or leftover placeholder. When a test needs a fake key or token, have it generate a random one when it runs instead of typing one.'

/**
 * One load's masking: the masker once it is open, the open in flight, the
 * saves in order, the calls whose stored record must be cut, and the names of
 * maskers a conversation swap dropped, whose values leave the environment
 * unless the next masker holds them.
 */
type Load = {
  readonly ownKeys: readonly OwnKey[]
  readonly env: EnvKeys
  readonly settings: Enabled<'secret_masking'>
  readonly fellBack: (note: string) => void
  readonly cut: Set<string>
  readonly leaving: Set<string>
  masker: Masker | null
  opening: Promise<Masker> | null
  saving: Promise<void>
}

// This load's state, for startSecretMasking. A reload runs a fresh module.
let current: Load | null = null

/**
 * Masks secrets in every row the conversation keeps, as names of environment
 * variables the pack sets to the values. Bash commands run as written and
 * the shell expands the names; Edit, Write and NotebookEdit get the values
 * written into their content, innermost. The results of Bash, Read, Grep,
 * Glob and LSP are masked as the tool returns them, since a Code Mode script
 * gets them before any row is stored. It installs last of all the features
 * (docs/spikes.md S10), so no other feature's tool.call hook sees a value put
 * back or a result unmasked. `ctx.ownKeys` gives the pack's own keys by value.
 */
export function installSecretMasking(on: On, settings: Enabled<'secret_masking'>, fellBack: (note: string) => void, ctx: FeatureContext): void {
  const load: Load = {
    ownKeys: ctx.ownKeys,
    env: ctx.env,
    settings,
    fellBack,
    cut: new Set(),
    leaving: new Set(),
    masker: null,
    opening: null,
    saving: Promise.resolve(),
  }

  on('session.append', async ($, e, next) => {
    if (!masksDoor(e.door)) return next(e)
    const masker = await readyMasker($, load)
    const { content } = e.message
    const changed = maskBlocks(content, (text) => masker.mask(text)) ?? cutRecords(content, load.cut)
    for (const id of toolResultIds(content)) load.cut.delete(id)
    // Each new name is set and saved before the row that shows it is stored.
    await save($, load, masker)
    return next(changed === null ? e : { ...e, message: { ...e.message, content: changed } })
  }).catch(($, e, next) => {
    if (next.called) return next(e)
    fellBack('a ' + e.door + ' row could not be masked, so its text was withheld: ' + oneLine(next.error.message ?? next.error.kind))
    return next({ ...e, message: { ...e.message, content: withheldBlocks(e.message.content) } })
  })

  // validate takes one unmatched prompt.compose hook per module, and Model tuning holds it: this one matches every model.
  on('prompt.compose', { model: /^/ }, async ($, e, next) => {
    const composed = await next(e)
    return { sections: [...composed.sections, SECTION] }
  })

  // A fork already holds its parent's conversation and a resume keeps its task,
  // which no hook can change. The pack's own agents carry the line in their
  // prompts. validate takes one unmatched agent.spawn hook per module, and
  // Subagent routing holds it: this one matches every type.
  on('agent.spawn', { subagentType: /^/ }, ($, e, next) => {
    const isNew = !e.fork && e.resume === undefined && !e.subagentType.startsWith(PLUGIN + ':')
    return next(isNew ? { ...e, prompt: e.prompt + '\n\n' + AGENT_NOTE } : e)
  }).catch(($, e, next) => next(e))

  // A conversation swapped in (a resume, a clear, a branch, a rewind) gets a
  // masker of its own, from the names kept with it. Those come back while
  // this hook runs, and every $.state read of one dispatch sees one moment,
  // so the masker opens at its next use, in a later dispatch (docs/spikes.md S8).
  on('session.load', async ($, e, next) => {
    // Saves under way land in the conversation whose names they hold.
    await load.saving
    const loaded = await next(e)
    if (loaded.skip !== undefined) return loaded
    for (const { name } of load.masker?.bindings() ?? []) load.leaving.add(name)
    load.masker = null
    load.opening = null
    return loaded
  }).catch(($, e, next) => next(e))

  // Bash runs as written. Its hook checks that each name a command reads
  // holds a value here and is set in the environment Bash inherits, then
  // masks what the command printed.
  on('tool.call', { tool: 'Bash' }, async ($, e, next) => {
    const { names, tokens } = references(e.command)
    // A command that reads no name runs as it came.
    if (names.length === 0 && tokens.length === 0) return maskResult($, load, await next(e))
    const masker = await readyMasker($, load)
    const held: (readonly [name: string, value: string])[] = []
    const missing: string[] = []
    for (const name of names) {
      const value = masker.valueOf(name)
      if (value === null) missing.push('$' + name)
      else held.push([name, value])
    }
    if (missing.length > 0 || tokens.length > 0) return { deny: refusal([...missing, ...tokens], masker.bindings().map(({ name }) => name)) }
    await save($, load, masker)
    const unset: (readonly [name: string, value: string])[] = []
    for (const [name, value] of held) {
      const why = await ensureSet($, name, value)
      if (why === undefined) continue
      unset.push([name, value])
      fellBack('$' + name + ' could not be set (' + why + '), so commands that use it carry its value: in auto mode they ask, and the prompt shows it')
    }
    return maskResult($, load, await next(unset.length === 0 ? e : { ...e, command: withExports(e.command, unset) }))
  }).catch(($, e, next) => refused(load, e.tool, next.error.message ?? next.error.kind))

  // A script gets the results of Read, Grep, Glob and LSP before any row is stored, so they are masked here too.
  on('tool.call', { tool: RESULT_TOOLS }, async ($, e, next) => maskResult($, load, await next(e))).catch(($, e, next) =>
    refused(load, e.tool, next.error.message ?? next.error.kind),
  )

  // A file needs the real value, so its content gets the values back: a rewrite.
  on('tool.call', { tool: FILE_TOOLS }, async ($, e, next) => {
    const masker = await readyMasker($, load)
    let call = e
    if (restoredFields(e).some(holdsPlaceholder)) {
      const restoration = restoreCall(e, masker)
      switch (restoration.kind) {
        case 'restored':
          call = restoration.call
          break
        case 'refused':
          return { deny: restoration.reason }
        default: {
          const unknown: never = restoration
          return unknown
        }
      }
    }
    const result = await next(call)
    // A record that holds a secret (an Edit's whole file, a Write's content) is cut from the result row.
    if (recordHoldsSecret(result.result, masker)) {
      load.cut.add(e.tool_use_id)
      for (const id of load.cut) if (load.cut.size > MAX_CUT) load.cut.delete(id)
    }
    return result
  }).catch(($, e, next) => {
    if (!next.called) return restoredFields(e).some(holdsPlaceholder) ? { deny: NOT_CHECKED } : next(e)
    // The tool ran but its record went unchecked: cut it.
    load.cut.add(e.tool_use_id)
    return next(e)
  })

  // Last: a throw above leaves the gate without a masker that would never open.
  ctx.outbound.maskWith((text) => {
    if (load.masker === null) throw new Error('secret masking has not read its key yet')
    return load.masker.mask(text)
  })
  current = load
}

/**
 * A call's result as a script and the transcript get it: each secret in its
 * text masked, and each new name set and kept before the result returns, so
 * the script can use the name at once. An unchanged result comes back as it
 * was, so the engine keeps what it made for it. An error the tool reported
 * comes back as a refusal that holds its masked text: the engine checks a
 * hook's answer against the tool's output shape, which an error's text does
 * not have (docs/spikes.md S8).
 */
async function maskResult($: EngineInterface, load: Load, result: ToolCallResult): Promise<ToolCallResult> {
  if (result.deny !== undefined) return result
  const masker = await readyMasker($, load)
  const mask = (text: string): string => masker.mask(text)
  if (result.isError === true) {
    const text = result.text ?? (typeof result.result === 'string' ? result.result : '')
    const masked = mask(text)
    if (masked === text) return result
    await save($, load, masker)
    return { deny: masked }
  }
  const record = maskRecord(result.result, mask)
  if (record === result.result) return result
  await save($, load, masker)
  return result.context === undefined ? { result: record } : { result: record, context: result.context }
}

/**
 * The answer of a masking hook that failed, with a receipt: a refusal, so no
 * result leaves unmasked. It never reads next.called, which the test kit of
 * Claude Code 2.1.337 reports false even after next settled.
 */
function refused(load: Load, tool: string, why: string): { readonly deny: string } {
  load.fellBack('a ' + tool + ' call could not be checked for secrets, so it was refused: ' + oneLine(why))
  return { deny: UNCHECKED }
}

/**
 * Takes the values an earlier load set out of the process environment, which
 * a reload keeps: a load with Secret masking off calls this at session start.
 * It checks every name the pack can set, since this load never knew which were
 * set. A name it cannot unset is named in a toast, because /modpack shows an
 * off feature as off. It never rejects.
 */
export async function stopSecretMasking($: EngineInterface): Promise<void> {
  const kept = await Promise.all(
    SETTABLE_NAMES.map(async (name): Promise<string | undefined> => {
      try {
        if ((await getName($, name)) === undefined) return undefined
        const why = await setName($, name, undefined)
        return why === undefined ? undefined : '$' + name + ' (' + why + ')'
      } catch (error) {
        return '$' + name + ' (' + oneLine(error) + ')'
      }
    }),
  )
  const left = kept.filter((item) => item !== undefined)
  if (left.length === 0) return
  const named = left.slice(0, 3).join(', ') + (left.length > 3 ? ' and ' + (left.length - 3) + ' more' : '')
  $.ui.toast(PLUGIN + ': Secret masking is off, but it could not unset ' + named + ', so the value stays in the environment until Claude Code exits.')
}

/** Opens the masker at session start, so the outbound gate's masker has its key before anything is sent. */
export async function startSecretMasking($: EngineInterface): Promise<void> {
  if (current === null) return
  await save($, current, await readyMasker($, current))
}

async function readyMasker($: EngineInterface, load: Load): Promise<Masker> {
  if (load.masker !== null) return load.masker
  if (load.opening !== null) return load.opening
  // An open that a swap overtook serves only the hooks already waiting on it.
  const opening: Promise<Masker> = openMasker($, load).then((masker) => {
    if (load.opening === opening) load.masker = masker
    return masker
  })
  load.opening = opening
  return opening
}

/**
 * A masker for the conversation: the key, the bindings kept with the
 * conversation (a reload keeps the process environment, so each name whose
 * variable holds the value its tag names gets that value back; a new process
 * holds none, until the secret is read again under the same name), and every
 * name the conversation shows, which is never minted again. The kept names
 * join the transcript once per turn, at its end, so a process killed mid-turn
 * leaves names shown that no binding holds: the conversation is read for them.
 * Each name a swap dropped leaves the environment unless this masker holds it.
 */
async function openMasker($: EngineInterface, load: Load): Promise<Masker> {
  const leaving = [...load.leaving]
  load.leaving.clear()
  const [key, shown, bound] = await Promise.all([
    readKey($, load.fellBack),
    shownNames($, load.fellBack),
    boundNames($, load.fellBack),
    readEnvKeys($, load.env),
  ])
  const masker = new Masker(key, detectors(withEnvKeys(load.ownKeys, load.env.all), load.settings.extraPatterns), load.settings, bound, shown)
  const values = await Promise.all(bound.map(({ name }) => getName($, name).catch(() => undefined)))
  bound.forEach(({ name }, index) => {
    const value = values[index]
    if (value !== undefined) masker.fill(name, value)
  })
  for (const name of leaving) if (masker.valueOf(name) === null) await setName($, name, undefined).catch(() => undefined)
  return masker
}

/** The bindings kept with the conversation; none, with a receipt, when they cannot be read. */
async function boundNames($: EngineInterface, fellBack: (note: string) => void): Promise<readonly Binding[]> {
  const lost = ', so names from before this load hold no secret, and a secret read again gets a new name'
  let kept: unknown
  try {
    kept = (await $.state.get(NAMES)).value
  } catch (error) {
    fellBack('the secret names kept with the conversation could not be read' + lost + ': ' + oneLine(error))
    return []
  }
  const bound = namesFromKept(kept)
  if (bound !== null) return bound
  fellBack('the secret names kept with the conversation have a form this version cannot read' + lost)
  return []
}

/** The names the conversation shows, read off its newest 4096 messages. */
async function shownNames($: EngineInterface, fellBack: (note: string) => void): Promise<readonly string[]> {
  try {
    return namesIn(JSON.stringify(await $.session.messages({ as: 'api' })))
  } catch (error) {
    fellBack('the conversation could not be read for secret names, so a name it shows may be minted again: ' + oneLine(error))
    return []
  }
}

/**
 * Sets each name masking minted or filled since the last save, then keeps
 * every binding with the conversation. Saves run one after another. A name
 * that cannot be set is left to the Bash hook, which sets it again or falls
 * back, with a receipt. A masker a swap dropped keeps nothing: its names
 * belong to the conversation that left.
 */
async function save($: EngineInterface, load: Load, masker: Masker): Promise<void> {
  const unsaved = masker.takeUnsaved()
  if (unsaved.length === 0) return load.saving
  load.saving = load.saving.then(async () => {
    await Promise.all(unsaved.map(([name, value]) => setName($, name, value).catch(() => undefined)))
    if (load.masker !== masker) return
    try {
      await $.state.set(NAMES, keptNames(masker.bindings()), { lasts: 'transcript' })
    } catch (error) {
      load.fellBack('the secret names could not be kept with the conversation (' + oneLine(error) + '), so after a resume a secret read again gets a new name')
    }
  })
  return load.saving
}

/** Undefined once the variable holds the value; else why it does not. */
async function ensureSet($: EngineInterface, name: string, value: string): Promise<string | undefined> {
  try {
    if ((await getName($, name)) === value) return undefined
    return await setName($, name, value)
  } catch (error) {
    return oneLine(error)
  }
}

/**
 * The HMAC key from $.store, made and saved on first use. Sessions share the
 * store, so a value keeps its tag across sessions and resumes. A store that
 * fails, or a value of a form this version cannot read, leaves a key for this
 * load alone and a receipt. Such a value is never overwritten.
 */
async function readKey($: EngineInterface, fellBack: (note: string) => void): Promise<Uint8Array> {
  let stored: unknown
  try {
    stored = await $.store.get(STORE_KEY)
    if (stored === undefined) {
      const key = newKey()
      if ((await $.store.set(STORE_KEY, keyRecord(key), { ifVersion: 0 })).isSet) return key
      // Another session saved its key first.
      stored = await $.store.get(STORE_KEY)
    }
  } catch (error) {
    fellBack('the placeholder key could not be read or saved, so this load uses a key of its own: ' + oneLine(error))
    return newKey()
  }
  const key = keyFromStore(stored)
  if (key !== null) return key
  fellBack('the stored placeholder key has a form this version cannot read, so this load uses a key of its own')
  return newKey()
}

// $.env.set and $.env.get take only a literal name, so each settable name
// (SETTABLE_NAMES in the lib) is spelled out below; a test holds the two lists equal.

/** Sets a name's variable, or unsets it for undefined: undefined once done, else why not. */
async function setName($: EngineInterface, name: string, value: string | undefined): Promise<string | undefined> {
  switch (name) {
    case 'CCMP_TYPESAFE_KEY_1': return (await $.env.set('CCMP_TYPESAFE_KEY_1', value)).deny
    case 'CCMP_JUDGE_KEY_VARIABLE_1': return (await $.env.set('CCMP_JUDGE_KEY_VARIABLE_1', value)).deny
    case 'CCMP_TYPESAFE_API_KEY_1': return (await $.env.set('CCMP_TYPESAFE_API_KEY_1', value)).deny
    case 'CCMP_OPENROUTER_API_KEY_1': return (await $.env.set('CCMP_OPENROUTER_API_KEY_1', value)).deny
    case 'CCMP_MINIMAX_API_KEY_1': return (await $.env.set('CCMP_MINIMAX_API_KEY_1', value)).deny
    case 'CCMP_MOONSHOT_API_KEY_1': return (await $.env.set('CCMP_MOONSHOT_API_KEY_1', value)).deny
    case 'CCMP_ZAI_API_KEY_1': return (await $.env.set('CCMP_ZAI_API_KEY_1', value)).deny
    case 'CCMP_DEEPSEEK_API_KEY_1': return (await $.env.set('CCMP_DEEPSEEK_API_KEY_1', value)).deny
    case 'CCMP_OPENROUTER_KEY_1': return (await $.env.set('CCMP_OPENROUTER_KEY_1', value)).deny
    case 'CCMP_MINIMAX_KEY_1': return (await $.env.set('CCMP_MINIMAX_KEY_1', value)).deny
    case 'CCMP_MOONSHOT_KEY_1': return (await $.env.set('CCMP_MOONSHOT_KEY_1', value)).deny
    case 'CCMP_ZAI_KEY_1': return (await $.env.set('CCMP_ZAI_KEY_1', value)).deny
    case 'CCMP_DEEPSEEK_KEY_1': return (await $.env.set('CCMP_DEEPSEEK_KEY_1', value)).deny
    case 'CCMP_PRIVATE_KEY_1': return (await $.env.set('CCMP_PRIVATE_KEY_1', value)).deny
    case 'CCMP_PRIVATE_KEY_2': return (await $.env.set('CCMP_PRIVATE_KEY_2', value)).deny
    case 'CCMP_PRIVATE_KEY_3': return (await $.env.set('CCMP_PRIVATE_KEY_3', value)).deny
    case 'CCMP_PRIVATE_KEY_4': return (await $.env.set('CCMP_PRIVATE_KEY_4', value)).deny
    case 'CCMP_BEARER_TOKEN_1': return (await $.env.set('CCMP_BEARER_TOKEN_1', value)).deny
    case 'CCMP_BEARER_TOKEN_2': return (await $.env.set('CCMP_BEARER_TOKEN_2', value)).deny
    case 'CCMP_BEARER_TOKEN_3': return (await $.env.set('CCMP_BEARER_TOKEN_3', value)).deny
    case 'CCMP_BEARER_TOKEN_4': return (await $.env.set('CCMP_BEARER_TOKEN_4', value)).deny
    case 'CCMP_ANTHROPIC_KEY_1': return (await $.env.set('CCMP_ANTHROPIC_KEY_1', value)).deny
    case 'CCMP_ANTHROPIC_KEY_2': return (await $.env.set('CCMP_ANTHROPIC_KEY_2', value)).deny
    case 'CCMP_ANTHROPIC_KEY_3': return (await $.env.set('CCMP_ANTHROPIC_KEY_3', value)).deny
    case 'CCMP_ANTHROPIC_KEY_4': return (await $.env.set('CCMP_ANTHROPIC_KEY_4', value)).deny
    case 'CCMP_API_KEY_1': return (await $.env.set('CCMP_API_KEY_1', value)).deny
    case 'CCMP_API_KEY_2': return (await $.env.set('CCMP_API_KEY_2', value)).deny
    case 'CCMP_API_KEY_3': return (await $.env.set('CCMP_API_KEY_3', value)).deny
    case 'CCMP_API_KEY_4': return (await $.env.set('CCMP_API_KEY_4', value)).deny
    case 'CCMP_GITHUB_TOKEN_1': return (await $.env.set('CCMP_GITHUB_TOKEN_1', value)).deny
    case 'CCMP_GITHUB_TOKEN_2': return (await $.env.set('CCMP_GITHUB_TOKEN_2', value)).deny
    case 'CCMP_GITHUB_TOKEN_3': return (await $.env.set('CCMP_GITHUB_TOKEN_3', value)).deny
    case 'CCMP_GITHUB_TOKEN_4': return (await $.env.set('CCMP_GITHUB_TOKEN_4', value)).deny
    case 'CCMP_AWS_ACCESS_KEY_1': return (await $.env.set('CCMP_AWS_ACCESS_KEY_1', value)).deny
    case 'CCMP_AWS_ACCESS_KEY_2': return (await $.env.set('CCMP_AWS_ACCESS_KEY_2', value)).deny
    case 'CCMP_AWS_ACCESS_KEY_3': return (await $.env.set('CCMP_AWS_ACCESS_KEY_3', value)).deny
    case 'CCMP_AWS_ACCESS_KEY_4': return (await $.env.set('CCMP_AWS_ACCESS_KEY_4', value)).deny
    case 'CCMP_PATTERN_1': return (await $.env.set('CCMP_PATTERN_1', value)).deny
    case 'CCMP_PATTERN_2': return (await $.env.set('CCMP_PATTERN_2', value)).deny
    case 'CCMP_PATTERN_3': return (await $.env.set('CCMP_PATTERN_3', value)).deny
    case 'CCMP_PATTERN_4': return (await $.env.set('CCMP_PATTERN_4', value)).deny
    case 'CCMP_1': return (await $.env.set('CCMP_1', value)).deny
    case 'CCMP_2': return (await $.env.set('CCMP_2', value)).deny
    case 'CCMP_3': return (await $.env.set('CCMP_3', value)).deny
    case 'CCMP_4': return (await $.env.set('CCMP_4', value)).deny
    case 'CCMP_5': return (await $.env.set('CCMP_5', value)).deny
    case 'CCMP_6': return (await $.env.set('CCMP_6', value)).deny
    case 'CCMP_7': return (await $.env.set('CCMP_7', value)).deny
    case 'CCMP_8': return (await $.env.set('CCMP_8', value)).deny
    case 'CCMP_9': return (await $.env.set('CCMP_9', value)).deny
    case 'CCMP_10': return (await $.env.set('CCMP_10', value)).deny
    case 'CCMP_11': return (await $.env.set('CCMP_11', value)).deny
    case 'CCMP_12': return (await $.env.set('CCMP_12', value)).deny
    case 'CCMP_13': return (await $.env.set('CCMP_13', value)).deny
    case 'CCMP_14': return (await $.env.set('CCMP_14', value)).deny
    case 'CCMP_15': return (await $.env.set('CCMP_15', value)).deny
    case 'CCMP_16': return (await $.env.set('CCMP_16', value)).deny
    case 'CCMP_17': return (await $.env.set('CCMP_17', value)).deny
    case 'CCMP_18': return (await $.env.set('CCMP_18', value)).deny
    case 'CCMP_19': return (await $.env.set('CCMP_19', value)).deny
    case 'CCMP_20': return (await $.env.set('CCMP_20', value)).deny
    case 'CCMP_21': return (await $.env.set('CCMP_21', value)).deny
    case 'CCMP_22': return (await $.env.set('CCMP_22', value)).deny
    case 'CCMP_23': return (await $.env.set('CCMP_23', value)).deny
    case 'CCMP_24': return (await $.env.set('CCMP_24', value)).deny
    case 'CCMP_25': return (await $.env.set('CCMP_25', value)).deny
    case 'CCMP_26': return (await $.env.set('CCMP_26', value)).deny
    case 'CCMP_27': return (await $.env.set('CCMP_27', value)).deny
    case 'CCMP_28': return (await $.env.set('CCMP_28', value)).deny
    case 'CCMP_29': return (await $.env.set('CCMP_29', value)).deny
    case 'CCMP_30': return (await $.env.set('CCMP_30', value)).deny
    case 'CCMP_31': return (await $.env.set('CCMP_31', value)).deny
    case 'CCMP_32': return (await $.env.set('CCMP_32', value)).deny
    default: return 'the pack has no variable of that name to set'
  }
}

/** Reads a name's variable: undefined when unset or not one the pack sets. */
async function getName($: EngineInterface, name: string): Promise<string | undefined> {
  switch (name) {
    case 'CCMP_TYPESAFE_KEY_1': return $.env.get('CCMP_TYPESAFE_KEY_1')
    case 'CCMP_JUDGE_KEY_VARIABLE_1': return $.env.get('CCMP_JUDGE_KEY_VARIABLE_1')
    case 'CCMP_TYPESAFE_API_KEY_1': return $.env.get('CCMP_TYPESAFE_API_KEY_1')
    case 'CCMP_OPENROUTER_API_KEY_1': return $.env.get('CCMP_OPENROUTER_API_KEY_1')
    case 'CCMP_MINIMAX_API_KEY_1': return $.env.get('CCMP_MINIMAX_API_KEY_1')
    case 'CCMP_MOONSHOT_API_KEY_1': return $.env.get('CCMP_MOONSHOT_API_KEY_1')
    case 'CCMP_ZAI_API_KEY_1': return $.env.get('CCMP_ZAI_API_KEY_1')
    case 'CCMP_DEEPSEEK_API_KEY_1': return $.env.get('CCMP_DEEPSEEK_API_KEY_1')
    case 'CCMP_OPENROUTER_KEY_1': return $.env.get('CCMP_OPENROUTER_KEY_1')
    case 'CCMP_MINIMAX_KEY_1': return $.env.get('CCMP_MINIMAX_KEY_1')
    case 'CCMP_MOONSHOT_KEY_1': return $.env.get('CCMP_MOONSHOT_KEY_1')
    case 'CCMP_ZAI_KEY_1': return $.env.get('CCMP_ZAI_KEY_1')
    case 'CCMP_DEEPSEEK_KEY_1': return $.env.get('CCMP_DEEPSEEK_KEY_1')
    case 'CCMP_PRIVATE_KEY_1': return $.env.get('CCMP_PRIVATE_KEY_1')
    case 'CCMP_PRIVATE_KEY_2': return $.env.get('CCMP_PRIVATE_KEY_2')
    case 'CCMP_PRIVATE_KEY_3': return $.env.get('CCMP_PRIVATE_KEY_3')
    case 'CCMP_PRIVATE_KEY_4': return $.env.get('CCMP_PRIVATE_KEY_4')
    case 'CCMP_BEARER_TOKEN_1': return $.env.get('CCMP_BEARER_TOKEN_1')
    case 'CCMP_BEARER_TOKEN_2': return $.env.get('CCMP_BEARER_TOKEN_2')
    case 'CCMP_BEARER_TOKEN_3': return $.env.get('CCMP_BEARER_TOKEN_3')
    case 'CCMP_BEARER_TOKEN_4': return $.env.get('CCMP_BEARER_TOKEN_4')
    case 'CCMP_ANTHROPIC_KEY_1': return $.env.get('CCMP_ANTHROPIC_KEY_1')
    case 'CCMP_ANTHROPIC_KEY_2': return $.env.get('CCMP_ANTHROPIC_KEY_2')
    case 'CCMP_ANTHROPIC_KEY_3': return $.env.get('CCMP_ANTHROPIC_KEY_3')
    case 'CCMP_ANTHROPIC_KEY_4': return $.env.get('CCMP_ANTHROPIC_KEY_4')
    case 'CCMP_API_KEY_1': return $.env.get('CCMP_API_KEY_1')
    case 'CCMP_API_KEY_2': return $.env.get('CCMP_API_KEY_2')
    case 'CCMP_API_KEY_3': return $.env.get('CCMP_API_KEY_3')
    case 'CCMP_API_KEY_4': return $.env.get('CCMP_API_KEY_4')
    case 'CCMP_GITHUB_TOKEN_1': return $.env.get('CCMP_GITHUB_TOKEN_1')
    case 'CCMP_GITHUB_TOKEN_2': return $.env.get('CCMP_GITHUB_TOKEN_2')
    case 'CCMP_GITHUB_TOKEN_3': return $.env.get('CCMP_GITHUB_TOKEN_3')
    case 'CCMP_GITHUB_TOKEN_4': return $.env.get('CCMP_GITHUB_TOKEN_4')
    case 'CCMP_AWS_ACCESS_KEY_1': return $.env.get('CCMP_AWS_ACCESS_KEY_1')
    case 'CCMP_AWS_ACCESS_KEY_2': return $.env.get('CCMP_AWS_ACCESS_KEY_2')
    case 'CCMP_AWS_ACCESS_KEY_3': return $.env.get('CCMP_AWS_ACCESS_KEY_3')
    case 'CCMP_AWS_ACCESS_KEY_4': return $.env.get('CCMP_AWS_ACCESS_KEY_4')
    case 'CCMP_PATTERN_1': return $.env.get('CCMP_PATTERN_1')
    case 'CCMP_PATTERN_2': return $.env.get('CCMP_PATTERN_2')
    case 'CCMP_PATTERN_3': return $.env.get('CCMP_PATTERN_3')
    case 'CCMP_PATTERN_4': return $.env.get('CCMP_PATTERN_4')
    case 'CCMP_1': return $.env.get('CCMP_1')
    case 'CCMP_2': return $.env.get('CCMP_2')
    case 'CCMP_3': return $.env.get('CCMP_3')
    case 'CCMP_4': return $.env.get('CCMP_4')
    case 'CCMP_5': return $.env.get('CCMP_5')
    case 'CCMP_6': return $.env.get('CCMP_6')
    case 'CCMP_7': return $.env.get('CCMP_7')
    case 'CCMP_8': return $.env.get('CCMP_8')
    case 'CCMP_9': return $.env.get('CCMP_9')
    case 'CCMP_10': return $.env.get('CCMP_10')
    case 'CCMP_11': return $.env.get('CCMP_11')
    case 'CCMP_12': return $.env.get('CCMP_12')
    case 'CCMP_13': return $.env.get('CCMP_13')
    case 'CCMP_14': return $.env.get('CCMP_14')
    case 'CCMP_15': return $.env.get('CCMP_15')
    case 'CCMP_16': return $.env.get('CCMP_16')
    case 'CCMP_17': return $.env.get('CCMP_17')
    case 'CCMP_18': return $.env.get('CCMP_18')
    case 'CCMP_19': return $.env.get('CCMP_19')
    case 'CCMP_20': return $.env.get('CCMP_20')
    case 'CCMP_21': return $.env.get('CCMP_21')
    case 'CCMP_22': return $.env.get('CCMP_22')
    case 'CCMP_23': return $.env.get('CCMP_23')
    case 'CCMP_24': return $.env.get('CCMP_24')
    case 'CCMP_25': return $.env.get('CCMP_25')
    case 'CCMP_26': return $.env.get('CCMP_26')
    case 'CCMP_27': return $.env.get('CCMP_27')
    case 'CCMP_28': return $.env.get('CCMP_28')
    case 'CCMP_29': return $.env.get('CCMP_29')
    case 'CCMP_30': return $.env.get('CCMP_30')
    case 'CCMP_31': return $.env.get('CCMP_31')
    case 'CCMP_32': return $.env.get('CCMP_32')
    default: return undefined
  }
}
