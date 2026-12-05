import type { EngineInterface, On, PluginOptions, PromptComposeSection } from 'claude-code'
import { PLUGIN } from '../core/features'
import type { Enabled } from '../core/install'
import type { Outbound } from '../core/outbound'
import { oneLine } from '../core/receipts'
import {
  FILE_TOOLS,
  Masker,
  cutRecords,
  detectors,
  holdsPlaceholder,
  keyFromStore,
  keyRecord,
  maskBlocks,
  masksDoor,
  namesFromRecord,
  namesIn,
  namesRecord,
  newKey,
  recordHoldsSecret,
  references,
  refusal,
  restoreCall,
  restoredFields,
  toolResultIds,
  withExports,
  withheldBlocks,
  type Binding,
  type Detector,
} from './secret-masking.lib'

const STORE_KEY = 'secret-masking-key'
const NOT_CHECKED = 'Secret masking could not check the secret names in this call, so it did not run.'
// A marked call whose result row never comes (one cut short, say) is never taken back, so the marks are capped.
const MAX_CUT = 256
const SECTION: PromptComposeSection = {
  id: PLUGIN + ':secret-masking',
  text: [
    'Secret masking is on. A name of the form $CCMP_<KIND>_<n> or $CCMP_<n> stands for a secret that the ' + PLUGIN + ' plugin hid from you. An environment variable of that name holds the value.',
    '- In a shell command, use the name as a variable: unquoted or in double quotes, never in single quotes.',
    '- In file content, write the name as it is. The plugin writes the value into the file.',
    "- If a call is refused because a name holds no secret, read the secret's source again to get a name that works.",
  ].join('\n'),
  scope: 'session',
}

/** One load's masking: the masker once it is open, the open in flight, the saves in order, and the calls whose stored record must be cut. */
type Load = {
  readonly found: readonly Detector[]
  readonly settings: Enabled<'secret_masking'>
  readonly fellBack: (note: string) => void
  readonly cut: Set<string>
  masker: Masker | null
  opening: Promise<Masker> | null
  saving: Promise<void>
  // The session id the masker's conversation had when it opened, for CCMP_NAMES.
  session: string
}

// This load's state, for startSecretMasking. A reload runs a fresh module.
let current: Load | null = null

/**
 * Masks secrets in every row the conversation keeps, as names of environment
 * variables the pack sets to the values. Bash commands run as written and
 * the shell expands the names; Edit, Write and NotebookEdit get the values
 * written into their content, innermost. It installs last of all the features
 * (docs/spikes.md S10), so no other feature's tool.call hook sees a value put
 * back. `options` gives the pack's own keys by value.
 */
export function installSecretMasking(
  on: On,
  settings: Enabled<'secret_masking'>,
  fellBack: (note: string) => void,
  outbound: Outbound,
  options: PluginOptions,
): void {
  const load: Load = {
    found: detectors(options, settings.extraPatterns),
    settings,
    fellBack,
    cut: new Set(),
    masker: null,
    opening: null,
    saving: Promise.resolve(),
    session: '',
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

  // A conversation swapped in (a resume, a clear, a branch, a rewind) gets a
  // masker of its own, so a name it shows never stands for another value.
  // Each value the new masker does not hold leaves the environment, where it
  // would no longer be masked by value.
  on('session.load', async ($, e, next) => {
    const loaded = await next(e)
    if (loaded.skip !== undefined) return loaded
    const before = load.masker
    load.masker = null
    load.opening = null
    const after = await readyMasker($, load)
    for (const { name } of before?.bindings() ?? []) if (after.valueOf(name) === null) await setName($, name, undefined).catch(() => undefined)
    return loaded
  }).catch(($, e, next) => next(e))

  // Bash runs as written. This only checks that each name it reads holds a
  // value here and is set in the environment Bash inherits.
  on('tool.call', { tool: 'Bash' }, async ($, e, next) => {
    const { names, tokens } = references(e.command)
    // A command that reads no name runs as it came, with no key read.
    if (names.length === 0 && tokens.length === 0) return next(e)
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
    return next(unset.length === 0 ? e : { ...e, command: withExports(e.command, unset) })
  }).catch(($, e, next) => {
    if (next.called) return next(e)
    const { names, tokens } = references(e.command)
    return names.length > 0 || tokens.length > 0 ? { deny: NOT_CHECKED } : next(e)
  })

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
  outbound.maskWith((text) => {
    if (load.masker === null) throw new Error('secret masking has not read its key yet')
    return load.masker.mask(text)
  })
  current = load
}

/** Opens the masker at session start, so the outbound gate's masker has its key before anything is sent. */
export async function startSecretMasking($: EngineInterface): Promise<void> {
  if (current === null) return
  await save($, current, await readyMasker($, current))
}

async function readyMasker($: EngineInterface, load: Load): Promise<Masker> {
  if (load.masker !== null) return load.masker
  load.opening ??= openMasker($, load).then((masker) => {
    load.masker = masker
    return masker
  })
  return load.opening
}

/**
 * A masker for the conversation: the key, the bindings this process saved for
 * it (a reload keeps the process environment, so each name whose variable
 * holds the value its tag names gets that value back), and every name the
 * conversation shows, which is never minted again. A new process (--resume)
 * saved none, so the names a resumed conversation shows hold no secret until
 * the secret is read again, under a new name.
 */
async function openMasker($: EngineInterface, load: Load): Promise<Masker> {
  const [key, shown, { session, bound }] = await Promise.all([readKey($, load.fellBack), shownNames($, load.fellBack), savedNames($, load.fellBack)])
  const masker = new Masker(key, load.found, load.settings, bound, shown)
  const values = await Promise.all(bound.map(({ name }) => getName($, name).catch(() => undefined)))
  bound.forEach(({ name }, index) => {
    const value = values[index]
    if (value !== undefined) masker.fill(name, value)
  })
  load.session = session
  return masker
}

/** The conversation's session id, and the bindings this process saved for it in CCMP_NAMES. */
async function savedNames($: EngineInterface, fellBack: (note: string) => void): Promise<{ readonly session: string; readonly bound: readonly Binding[] }> {
  try {
    const [session, record] = await Promise.all([$.session.id(), $.env.get('CCMP_NAMES')])
    const bound = namesFromRecord(record, session)
    if (bound !== null) return { session, bound }
    fellBack('CCMP_NAMES holds a form this version cannot read, so names from before this load hold no secret until it is read again')
    return { session, bound: [] }
  } catch (error) {
    fellBack('the saved secret names could not be read, so names from before this load hold no secret until it is read again: ' + oneLine(error))
    return { session: '', bound: [] }
  }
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
 * Sets each name masking minted or filled since the last save, then saves
 * every binding in CCMP_NAMES. Saves run one after another. A name
 * that cannot be set is left to the Bash hook, which sets it again or falls
 * back, with a receipt.
 */
async function save($: EngineInterface, load: Load, masker: Masker): Promise<void> {
  const unsaved = masker.takeUnsaved()
  if (unsaved.length === 0) return load.saving
  load.saving = load.saving.then(async () => {
    await Promise.all(unsaved.map(([name, value]) => setName($, name, value).catch(() => undefined)))
    const saved = await $.env.set('CCMP_NAMES', namesRecord(load.session, masker.bindings())).catch((error: unknown) => ({ deny: oneLine(error) }))
    if (saved.deny !== undefined) load.fellBack('CCMP_NAMES could not be set (' + saved.deny + '), so after a reload the names hold no secret until it is read again')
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
