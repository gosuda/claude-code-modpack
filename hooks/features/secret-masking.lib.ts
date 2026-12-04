import type { ApiContentBlock, ToolCallInput } from 'claude-code'
import * as v from '../vendor/valibot/index.mjs'
import { RE2JS } from '../vendor/re2js/index.js'
import { SECRET_KEYS } from '../core/features'

// The tag and its retry on a tag another value holds are ported from omp2
// crates/secrets/src/placeholder.rs (MIT, Stencil Labs; see NOTICE). Its $$…$$
// form is not: $$ is the PID in bash. What is masked and what is restored
// follows dalgona's secret masking spec, reimplemented from its docs.

// SHA-256 (FIPS 180-4) and HMAC (RFC 2104) in plain code: the outbound gate's
// masker is synchronous, and the environment's crypto.subtle has only an async digest.
const ROUND = Uint32Array.of(
  0x428a2f98, 0x71374491, 0xb5c0fbcf, 0xe9b5dba5, 0x3956c25b, 0x59f111f1, 0x923f82a4, 0xab1c5ed5,
  0xd807aa98, 0x12835b01, 0x243185be, 0x550c7dc3, 0x72be5d74, 0x80deb1fe, 0x9bdc06a7, 0xc19bf174,
  0xe49b69c1, 0xefbe4786, 0x0fc19dc6, 0x240ca1cc, 0x2de92c6f, 0x4a7484aa, 0x5cb0a9dc, 0x76f988da,
  0x983e5152, 0xa831c66d, 0xb00327c8, 0xbf597fc7, 0xc6e00bf3, 0xd5a79147, 0x06ca6351, 0x14292967,
  0x27b70a85, 0x2e1b2138, 0x4d2c6dfc, 0x53380d13, 0x650a7354, 0x766a0abb, 0x81c2c92e, 0x92722c85,
  0xa2bfe8a1, 0xa81a664b, 0xc24b8b70, 0xc76c51a3, 0xd192e819, 0xd6990624, 0xf40e3585, 0x106aa070,
  0x19a4c116, 0x1e376c08, 0x2748774c, 0x34b0bcb5, 0x391c0cb3, 0x4ed8aa4a, 0x5b9cca4f, 0x682e6ff3,
  0x748f82ee, 0x78a5636f, 0x84c87814, 0x8cc70208, 0x90befffa, 0xa4506ceb, 0xbef9a3f7, 0xc67178f2,
)

const rotr = (x: number, n: number): number => (x >>> n) | (x << (32 - n))

export function sha256(message: Uint8Array): Uint8Array {
  const blocks = Math.ceil((message.length + 9) / 64)
  const padded = new Uint8Array(blocks * 64)
  padded.set(message)
  padded[message.length] = 0x80
  const view = new DataView(padded.buffer)
  const bits = message.length * 8
  view.setUint32(padded.length - 8, Math.floor(bits / 0x1_0000_0000))
  view.setUint32(padded.length - 4, bits >>> 0)
  const state = Uint32Array.of(0x6a09e667, 0xbb67ae85, 0x3c6ef372, 0xa54ff53a, 0x510e527f, 0x9b05688c, 0x1f83d9ab, 0x5be0cd19)
  const w = new Uint32Array(64)
  const at = (array: Uint32Array, i: number): number => array[i] ?? 0
  for (let block = 0; block < blocks; block += 1) {
    for (let i = 0; i < 16; i += 1) w[i] = view.getUint32(block * 64 + i * 4)
    for (let i = 16; i < 64; i += 1) {
      const w15 = at(w, i - 15)
      const w2 = at(w, i - 2)
      w[i] = at(w, i - 16) + (rotr(w15, 7) ^ rotr(w15, 18) ^ (w15 >>> 3)) + at(w, i - 7) + (rotr(w2, 17) ^ rotr(w2, 19) ^ (w2 >>> 10))
    }
    const r = Uint32Array.from(state)
    for (let i = 0; i < 64; i += 1) {
      const [a, b, c, d, e, f, g, h] = [at(r, 0), at(r, 1), at(r, 2), at(r, 3), at(r, 4), at(r, 5), at(r, 6), at(r, 7)]
      const t1 = h + (rotr(e, 6) ^ rotr(e, 11) ^ rotr(e, 25)) + ((e & f) ^ (~e & g)) + at(ROUND, i) + at(w, i)
      const t2 = (rotr(a, 2) ^ rotr(a, 13) ^ rotr(a, 22)) + ((a & b) ^ (a & c) ^ (b & c))
      r.set([t1 + t2, a, b, c, d + t1, e, f, g])
    }
    for (let i = 0; i < 8; i += 1) state[i] = at(state, i) + at(r, i)
  }
  const digest = new Uint8Array(32)
  const out = new DataView(digest.buffer)
  for (let i = 0; i < 8; i += 1) out.setUint32(i * 4, at(state, i))
  return digest
}

export function hmacSha256(key: Uint8Array, message: Uint8Array): Uint8Array {
  const block = new Uint8Array(64)
  block.set(key.length > 64 ? sha256(key) : key)
  const inner = new Uint8Array(64 + message.length)
  const outer = new Uint8Array(64 + 32)
  for (let i = 0; i < 64; i += 1) {
    inner[i] = (block[i] ?? 0) ^ 0x36
    outer[i] = (block[i] ?? 0) ^ 0x5c
  }
  inner.set(message, 64)
  outer.set(sha256(inner), 64)
  return sha256(outer)
}

const TAG_DIGITS = 'ABCDEFGHIJKLMNOPQRSTUVWXYZ0123456789'

/** omp2's build_hash_base: the first 8 bytes of HMAC-SHA256(key, value) as 12 base-36 digits, least significant first. */
export function tagOf(key: Uint8Array, value: string): string {
  let rest = new DataView(hmacSha256(key, new TextEncoder().encode(value)).buffer).getBigUint64(0)
  let tag = ''
  for (let i = 0; i < 12; i += 1) {
    tag += TAG_DIGITS.charAt(Number(rest % 36n))
    rest /= 36n
  }
  return tag
}

// A placeholder reads ⟦SECRET:LABEL:TAG⟧, or ⟦SECRET:TAG⟧ with labels off: the
// brackets are U+27E6 and U+27E7, and no character in it means anything to a
// shell. The outbound gate's ⟦SECRET:LABEL:REDACTED⟧ has the same grammar and
// stands for no value.
const PLACEHOLDER = '⟦SECRET:(?:[A-Z0-9_]{1,32}:)?(?:[A-Z0-9]{12}|REDACTED)⟧'
const TAG_AT_END = /([A-Z0-9]{12}|REDACTED)⟧$/

export function placeholder(label: string | null, tag: string): string {
  return label === null ? '⟦SECRET:' + tag + '⟧' : '⟦SECRET:' + label + ':' + tag + '⟧'
}

/** Whether the text holds anything of the placeholder grammar, known here or not. */
export function holdsPlaceholder(text: string): boolean {
  return new RegExp(PLACEHOLDER).test(text)
}

// The outbound gate's key and token formats, copied from hooks/core/outbound.ts,
// which does not export them. A test holds the two copies to the same output.
const LEFT = String.raw`(?:^|[^A-Za-z0-9_]|\\[nrt]|\\u[0-9A-Fa-f]{4}|%[0-9A-Fa-f]{2})`
const LINE = String.raw`[A-Za-z0-9+/=]+(?:\r?\n|(?:\\r)?\\n)`
const BEGIN = String.raw`-----BEGIN[ A-Z0-9]*PRIVATE KEY(?: BLOCK)?-----`
const END = String.raw`-----END[ A-Z0-9]*PRIVATE KEY(?: BLOCK)?-----`
const FORMATS: readonly (readonly [label: string, source: string])[] = [
  ['PRIVATE_KEY', `${BEGIN}(?:[\\s\\S]*?${END}|[\\s\\S]*)|(?:${LINE})*[A-Za-z0-9+/=]*${END}`],
  ['BEARER_TOKEN', `(?i)${LEFT}bearer(?:[ \\t]|%20)+([A-Za-z0-9._~+/-]{16,}=*)`],
  ['ANTHROPIC_KEY', `${LEFT}(sk-ant-[A-Za-z0-9_-]{20,})`],
  ['API_KEY', `${LEFT}(sk-[A-Za-z0-9_-]{20,})`],
  ['GITHUB_TOKEN', 'gh[pousr]_[A-Za-z0-9]{36,}|github_pat_[A-Za-z0-9_]{22,}'],
  ['AWS_ACCESS_KEY', '(?:A3T[A-Z0-9]|AKIA|ASIA|ABIA|ACCA)[A-Z0-9]{16}'],
]

/** One way to find secrets, with the label its placeholders carry. */
export type Detector =
  | { readonly kind: 'literal'; readonly label: string; readonly value: string }
  | { readonly kind: 'pattern'; readonly label: string; readonly pattern: RE2JS; readonly group: 0 | 1 }

// A format with a group masks the group and keeps the text before it, as the gate does.
const FORMAT_DETECTORS: readonly Detector[] = FORMATS.map(([label, source]) => {
  const pattern = RE2JS.compile(source)
  return { kind: 'pattern', label, pattern, group: pattern.groupCount() > 0 ? 1 : 0 }
})

const OwnKey = v.pipe(v.string(), v.trim(), v.nonEmpty())

/**
 * The detectors in the order they run: the pack's own keys by value, longest
 * first, whatever their shape (read from the raw options, as the outbound gate
 * reads them); the gate's formats; then each extra pattern, matched whole.
 */
export function detectors(options: Readonly<Record<string, unknown>>, extraPatterns: readonly RE2JS[]): readonly Detector[] {
  const own: { readonly label: string; readonly value: string }[] = []
  for (const key of SECRET_KEYS) {
    const parsed = v.safeParse(OwnKey, options[key])
    if (parsed.success) own.push({ label: key.toUpperCase(), value: parsed.output })
  }
  own.sort((a, b) => b.value.length - a.value.length)
  return [
    ...own.map((key): Detector => ({ kind: 'literal', ...key })),
    ...FORMAT_DETECTORS,
    ...extraPatterns.map((pattern, index): Detector => ({ kind: 'pattern', label: 'PATTERN_' + (index + 1), pattern, group: 0 })),
  ]
}

type Span = readonly [start: number, end: number]

function spans(text: string, detector: Detector): readonly Span[] {
  const found: Span[] = []
  switch (detector.kind) {
    case 'literal': {
      const { value } = detector
      for (let at = text.indexOf(value); at >= 0; at = text.indexOf(value, at + value.length)) found.push([at, at + value.length])
      return found
    }
    case 'pattern': {
      // test() runs re2js's fast matcher; the search with groups below is slow.
      if (!detector.pattern.test(text)) return found
      const matcher = detector.pattern.matcher(text)
      while (matcher.find()) {
        const start = matcher.start(detector.group)
        const end = matcher.end(detector.group)
        if (start >= 0 && end > start) found.push([start, end])
      }
      return found
    }
    default: {
      const unknown: never = detector
      return unknown
    }
  }
}

/** The text cut into runs, each a placeholder or the plain text between two. */
function runs(text: string): readonly (readonly [isPlaceholder: boolean, text: string])[] {
  const found: (readonly [boolean, string])[] = []
  let at = 0
  const scanner = new RegExp(PLACEHOLDER, 'g')
  for (let match = scanner.exec(text); match !== null; match = scanner.exec(text)) {
    found.push([false, text.slice(at, match.index)], [true, match[0]])
    at = match.index + match[0].length
  }
  found.push([false, text.slice(at)])
  return found
}

/**
 * Whether masking would change the text: a detector finds a value of at least
 * minLength characters outside every placeholder. One pass is enough, since a
 * later pass finds more only after this one found something.
 */
export function findsSecret(text: string, found: readonly Detector[], minLength: number): boolean {
  return runs(text).some(
    ([isPlaceholder, part]) =>
      !isPlaceholder && found.some((detector) => spans(part, detector).some(([start, end]) => [...part.slice(start, end)].length >= minLength)),
  )
}

/** Whether any text in a tool's structured record holds a secret. */
export function recordHoldsSecret(record: unknown, found: readonly Detector[], minLength: number): boolean {
  if (typeof record === 'string') return findsSecret(record, found, minLength)
  if (Array.isArray(record)) return record.some((item) => recordHoldsSecret(item, found, minLength))
  if (typeof record === 'object' && record !== null) return Object.values(record).some((item) => recordHoldsSecret(item, found, minLength))
  return false
}

/** Restored text, and the placeholders left in it. */
export type Restored = { readonly text: string; readonly missing: readonly string[] }

/**
 * Masks secrets as placeholders and puts their values back. The values it
 * masked live in this object alone, for one load of the module: nothing is
 * written down, so a restart or a reload forgets them.
 */
export class Masker {
  readonly #key: Uint8Array
  readonly #detectors: readonly Detector[]
  readonly #minLength: number
  readonly #showLabels: boolean
  readonly #valueByTag = new Map<string, string>()
  readonly #tagByValue = new Map<string, string>()

  constructor(key: Uint8Array, found: readonly Detector[], settings: { readonly minLength: number; readonly showLabels: boolean }) {
    this.#key = key
    this.#detectors = found
    this.#minLength = settings.minLength
    this.#showLabels = settings.showLabels
  }

  /**
   * The text with each secret replaced by its placeholder. Placeholders stay
   * whole: detectors see only the text between them. The detectors run in
   * order and again until nothing changes, because a placeholder can open a
   * word boundary that a format needs.
   */
  mask(text: string): string {
    let current = text
    for (;;) {
      const next = this.#detectors.reduce((masked, detector) => this.#maskOutsidePlaceholders(masked, detector), current)
      if (next === current) return current
      current = next
    }
  }

  /** The text with each placeholder's value put back, and the placeholders this load holds no value for. */
  restore(text: string): Restored {
    const missing: string[] = []
    let restored = ''
    let at = 0
    const scanner = new RegExp(PLACEHOLDER, 'g')
    for (let found = scanner.exec(text); found !== null; found = scanner.exec(text)) {
      const whole = found[0]
      const value = this.#valueByTag.get(TAG_AT_END.exec(whole)?.[1] ?? '')
      if (value === undefined) missing.push(whole)
      restored += text.slice(at, found.index) + (value ?? whole)
      at = found.index + whole.length
    }
    return { text: restored + text.slice(at), missing }
  }

  #maskOutsidePlaceholders(text: string, detector: Detector): string {
    return runs(text)
      .map(([isPlaceholder, part]) => (isPlaceholder ? part : this.#maskPlain(part, detector)))
      .join('')
  }

  #maskPlain(text: string, detector: Detector): string {
    let masked = ''
    let at = 0
    for (const [start, end] of spans(text, detector)) {
      const value = text.slice(start, end)
      if ([...value].length < this.#minLength) continue
      masked += text.slice(at, start) + placeholder(this.#showLabels ? detector.label : null, this.#tagFor(value))
      at = end
    }
    return masked + text.slice(at)
  }

  #tagFor(value: string): string {
    const known = this.#tagByValue.get(value)
    if (known !== undefined) return known
    // As omp2 does, a tag another value holds is retried with the attempt appended.
    let tag = tagOf(this.#key, value)
    for (let attempt = 1; this.#valueByTag.has(tag); attempt += 1) tag = tagOf(this.#key, value + '\x00' + attempt)
    this.#valueByTag.set(tag, value)
    this.#tagByValue.set(value, tag)
    return tag
  }
}

/** The tools whose placeholders are put back, innermost, before they run. */
export const RESTORED_TOOLS: readonly ['Bash', 'Edit', 'Write', 'NotebookEdit'] = ['Bash', 'Edit', 'Write', 'NotebookEdit']

export type RestoredCall = Extract<ToolCallInput, { readonly tool: (typeof RESTORED_TOOLS)[number] }>

/** The fields a call's placeholders are put back in: a command or file content, never a path. */
export function restoredFields(call: RestoredCall): readonly string[] {
  switch (call.tool) {
    case 'Bash':
      return [call.command]
    case 'Edit':
      return [call.old_string, call.new_string]
    case 'Write':
      return [call.content]
    case 'NotebookEdit':
      return [call.new_source]
    default: {
      const unknown: never = call
      return unknown
    }
  }
}

export type CallRestoration =
  | { readonly kind: 'restored'; readonly call: RestoredCall }
  | { readonly kind: 'refused'; readonly reason: string }

/** The call with its values put back, or a refusal naming each placeholder that has none here. */
export function restoreCall(call: RestoredCall, masker: Masker): CallRestoration {
  const missing = new Set<string>()
  const restore = (text: string): string => {
    const restored = masker.restore(text)
    for (const item of restored.missing) missing.add(item)
    return restored.text
  }
  let restored: RestoredCall
  switch (call.tool) {
    case 'Bash':
      restored = { ...call, command: restore(call.command) }
      break
    case 'Edit':
      restored = { ...call, old_string: restore(call.old_string), new_string: restore(call.new_string) }
      break
    case 'Write':
      restored = { ...call, content: restore(call.content) }
      break
    case 'NotebookEdit':
      restored = { ...call, new_source: restore(call.new_source) }
      break
    default: {
      const unknown: never = call
      return unknown
    }
  }
  return missing.size === 0 ? { kind: 'restored', call: restored } : { kind: 'refused', reason: refusal([...missing]) }
}

const NAMED = 3

function listed(items: readonly string[]): string {
  const named = items.slice(0, NAMED).join(', ')
  return items.length > NAMED ? named + ' and ' + (items.length - NAMED) + ' more' : named
}

function refusal(missing: readonly string[]): string {
  const redactions = missing.filter((item) => item.endsWith(':REDACTED⟧'))
  const unknown = missing.filter((item) => !item.endsWith(':REDACTED⟧'))
  const parts = ['Secret masking refused this call.']
  if (unknown.length > 0) {
    parts.push(
      listed(unknown) +
        (unknown.length === 1 ? ' has' : ' have') +
        ' no value in this session, as after a restart or a reload. Read the secret from its source again to get a placeholder that works.',
    )
  }
  if (redactions.length > 0) {
    parts.push(listed(redactions) + (redactions.length === 1 ? ' is a redaction and stands' : ' are redactions and stand') + ' for no value.')
  }
  return parts.join(' ')
}

const WITHHELD = '[cc-modpack withheld this text: secret masking failed on it]'
const TextBlock = v.object({ type: v.literal('text'), text: v.string() })
const ToolResultBlock = v.object({
  type: v.literal('tool_result'),
  content: v.union([v.string(), v.array(v.looseObject({ type: v.string() }))]),
})

function changeText(block: ApiContentBlock, change: (text: string) => string): ApiContentBlock {
  const text = v.safeParse(TextBlock, block)
  if (text.success) {
    const changed = change(text.output.text)
    return changed === text.output.text ? block : { ...block, text: changed }
  }
  const result = v.safeParse(ToolResultBlock, block)
  if (!result.success) return block
  const { content } = result.output
  if (typeof content === 'string') {
    const changed = change(content)
    return changed === content ? block : { ...block, content: changed }
  }
  const parts = content.map((part) => changeText(part, change))
  return parts.some((part, index) => part !== content[index]) ? { ...block, content: parts } : block
}

/**
 * A row's blocks with each text masked, or null when nothing changed: the
 * text blocks and a tool result's text. Media, thinking and tool calls pass
 * as they are; the engine pins them.
 */
export function maskBlocks(blocks: readonly ApiContentBlock[], mask: (text: string) => string): ApiContentBlock[] | null {
  const masked = blocks.map((block) => changeText(block, mask))
  return masked.some((block, index) => block !== blocks[index]) ? masked : null
}

/** A row's blocks with each text replaced by a notice: what is stored when masking it failed. */
export function withheldBlocks(blocks: readonly ApiContentBlock[]): ApiContentBlock[] {
  return blocks.map((block) => changeText(block, () => WITHHELD))
}

const CUT = '[cc-modpack secret masking cut the stored record of this result, which held a secret]'
const ToolResultId = v.object({ type: v.literal('tool_result'), tool_use_id: v.string() })
const ToolResultWithId = v.object({ ...ToolResultId.entries, content: ToolResultBlock.entries.content })

/** The ids of a row's tool results. */
export function toolResultIds(blocks: readonly ApiContentBlock[]): readonly string[] {
  return blocks.flatMap((block) => {
    const result = v.safeParse(ToolResultId, block)
    return result.success ? [result.output.tool_use_id] : []
  })
}

/**
 * A row's blocks with a note added to each tool result whose id is in ids, or
 * null when none is. The engine stores a tool's structured record (an Edit's
 * whole file, a Write's content) beside its result unless a hook changed the
 * result's text; a changed text cuts the record to ids, paths and counts.
 */
export function cutRecords(blocks: readonly ApiContentBlock[], ids: ReadonlySet<string>): ApiContentBlock[] | null {
  if (!toolResultIds(blocks).some((id) => ids.has(id))) return null
  return blocks.map((block) => {
    const result = v.safeParse(ToolResultWithId, block)
    if (!result.success || !ids.has(result.output.tool_use_id)) return block
    const { content } = result.output
    return { ...block, content: typeof content === 'string' ? content + '\n' + CUT : [...content, { type: 'text', text: CUT }] }
  })
}

// The HMAC key's record in $.store. Each form carries its version; a reader
// that knows no form of a value leaves it alone.
const StoredKey = v.variant('version', [v.object({ version: v.literal(1), key: v.pipe(v.string(), v.regex(/^[0-9a-f]{64}$/)) })])

export type StoredKeyRecord = { readonly version: 1; readonly key: string }

/** A fresh random 32-byte key. */
export function newKey(): Uint8Array {
  return crypto.getRandomValues(new Uint8Array(32))
}

export function keyRecord(key: Uint8Array): StoredKeyRecord {
  return { version: 1, key: Array.from(key, (byte) => byte.toString(16).padStart(2, '0')).join('') }
}

/** The key a stored record holds, or null for a value of no form this version reads. */
export function keyFromStore(value: unknown): Uint8Array | null {
  const parsed = v.safeParse(StoredKey, value)
  if (!parsed.success) return null
  const { key } = parsed.output
  return Uint8Array.from({ length: key.length / 2 }, (_, index) => Number.parseInt(key.slice(index * 2, index * 2 + 2), 16))
}
