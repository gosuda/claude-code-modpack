import type { EngineInterface, On, PluginOptions } from 'claude-code'
import type { Enabled } from '../core/install'
import type { Outbound } from '../core/outbound'
import { oneLine } from '../core/receipts'
import {
  Masker,
  RESTORED_TOOLS,
  cutRecords,
  detectors,
  holdsPlaceholder,
  keyFromStore,
  keyRecord,
  maskBlocks,
  newKey,
  recordHoldsSecret,
  restoreCall,
  restoredFields,
  toolResultIds,
  withheldBlocks,
  type Detector,
} from './secret-masking.lib'

const STORE_KEY = 'secret-masking-key'
// The plan's doors: rows the model reads that carry text from outside the conversation.
const DOORS: readonly ['prompt', 'tool-result', 'attachment', 'hook-context', 'compaction'] = [
  'prompt',
  'tool-result',
  'attachment',
  'hook-context',
  'compaction',
]
const NOT_RESTORED = 'Secret masking could not put the secrets back into this call, so it did not run.'
// A marked call whose result row never comes (one cut short, say) is never taken back, so the marks are capped.
const MAX_CUT = 256

/** One load's masking: the masker once the key is read, the read in flight, and the calls whose stored record must be cut. */
type Load = {
  readonly found: readonly Detector[]
  readonly settings: Enabled<'secret_masking'>
  readonly fellBack: (note: string) => void
  readonly cut: Set<string>
  masker: Masker | null
  reading: Promise<Masker> | null
}

// This load's state, for startSecretMasking. A reload runs a fresh module.
let current: Load | null = null

/**
 * Masks secrets in the rows the model reads, and puts them back innermost
 * before Bash, Edit, Write and NotebookEdit run. It installs last of all the
 * features (docs/spikes.md S10), so no other feature's tool.call hook sees a
 * value put back. `options` gives the pack's own keys by value.
 */
export function installSecretMasking(
  on: On,
  settings: Enabled<'secret_masking'>,
  fellBack: (note: string) => void,
  outbound: Outbound,
  options: PluginOptions,
): void {
  const load: Load = { found: detectors(options, settings.extraPatterns), settings, fellBack, cut: new Set(), masker: null, reading: null }

  on('session.append', { door: DOORS }, async ($, e, next) => {
    const masker = await readyMasker($, load)
    const { content } = e.message
    const changed = maskBlocks(content, (text) => masker.mask(text)) ?? cutRecords(content, load.cut)
    for (const id of toolResultIds(content)) load.cut.delete(id)
    return next(changed === null ? e : { ...e, message: { ...e.message, content: changed } })
  }).catch(($, e, next) => {
    if (next.called) return next(e)
    fellBack('a ' + e.door + ' row could not be masked, so its text was withheld: ' + oneLine(next.error.message ?? next.error.kind))
    return next({ ...e, message: { ...e.message, content: withheldBlocks(e.message.content) } })
  })

  on('tool.call', { tool: RESTORED_TOOLS }, async ($, e, next) => {
    let call = e
    // A call with nothing of the placeholder grammar runs as it came, with no key read.
    if (restoredFields(e).some(holdsPlaceholder)) {
      const restoration = restoreCall(e, await readyMasker($, load))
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
    if (recordHoldsSecret(result.result, load.found, settings.minLength)) {
      load.cut.add(e.tool_use_id)
      for (const id of load.cut) if (load.cut.size > MAX_CUT) load.cut.delete(id)
    }
    return result
  }).catch(($, e, next) => {
    if (!next.called) return restoredFields(e).some(holdsPlaceholder) ? { deny: NOT_RESTORED } : next(e)
    // The tool ran but its record went unchecked: cut it.
    load.cut.add(e.tool_use_id)
    return next(e)
  })

  // Last: a throw above leaves the gate without a masker that would never get its key.
  outbound.maskWith((text) => {
    if (load.masker === null) throw new Error('secret masking has not read its key yet')
    return load.masker.mask(text)
  })
  current = load
}

/** Reads the key at session start, so the outbound gate's masker has it before anything is sent. */
export async function startSecretMasking($: EngineInterface): Promise<void> {
  if (current !== null) await readyMasker($, current)
}

async function readyMasker($: EngineInterface, load: Load): Promise<Masker> {
  if (load.masker !== null) return load.masker
  load.reading ??= readKey($, load.fellBack).then((key) => {
    const masker = new Masker(key, load.found, load.settings)
    load.masker = masker
    return masker
  })
  return load.reading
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
