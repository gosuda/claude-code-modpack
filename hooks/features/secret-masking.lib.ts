import type { ApiContentBlock, SessionAppendDoor, ToolCallInput } from 'claude-code'
import * as v from '../vendor/valibot/index.mjs'
import type { RE2JS } from '../vendor/re2js/index.js'
import { SECRET_KEYS } from '../core/features'
import type { OwnKey } from '../core/install'
import { KEY_VARIABLE_LABEL, KEY_VARIABLES, type LabelledVariable } from '../core/key-variable'
import { FORMATS, spans as formatSpans, type Span } from '../core/outbound'

// The tag and its retry on a tag another value holds are ported from omp2
// crates/secrets/src/placeholder.rs (MIT, Stencil Labs; see NOTICE). Its $$…$$
// form is not: $$ is the PID in bash. What is masked and what is restored
// follows dalgona's secret masking spec (docs/dal/spec/secrets.md), reimplemented
// from the document; no dalgona code is copied.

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


// A secret becomes the name of an environment variable that holds it:
// $CCMP_<LABEL>_<n>, or $CCMP_<n> with labels off. $.env.set takes only a
// literal name (docs/spikes.md S8), so a name cannot carry the tag: n is the
// lowest number free for that label, and the tag binds the name to its value.
// The name matches ^CCMP_[A-Z0-9_]+$ and holds no brace, backtick or quote, so
// a shell expands it and a script's template literal keeps it as written.
// Where a letter, digit or underscore follows, the masker writes ${NAME}: a
// shell then ends the name there, and a template literal throws, failing safe.

/** How many names of each label the pack can set; secret-masking.ts spells each one. */
const NAMES_PER_LABEL = 4
const NAMES_UNLABELLED = 32
/** The label of every extra pattern's secrets. */
export const PATTERN_LABEL = 'PATTERN'

const numbered = (prefix: string, count: number): readonly string[] => Array.from({ length: count }, (_, index) => prefix + (index + 1))

/** Every name the pack can set as a variable: one per own key and for the judge's key variable, four per other label, and 32 without a label. */
export const SETTABLE_NAMES: readonly string[] = [
  ...SECRET_KEYS.map((key) => 'CCMP_' + key.toUpperCase() + '_1'),
  'CCMP_' + KEY_VARIABLE_LABEL + '_1',
...Object.values(KEY_VARIABLES).map((name) => 'CCMP_' + name + '_1'),
  ...[...FORMATS.map((format) => format.label), PATTERN_LABEL].flatMap((label) => numbered('CCMP_' + label + '_', NAMES_PER_LABEL)),
  ...numbered('CCMP_', NAMES_UNLABELLED),
]

const NAME_CHAR = /[A-Za-z0-9_]/
// A name as the masker writes it, and outbound's redaction or Wave 2's
// placeholder, which stand for no value. Detection never looks inside either.
const PLACEHOLDER = String.raw`\$\{(CCMP_[A-Za-z0-9_]*)\}|\$(CCMP_[A-Za-z0-9_]*)`
const TOKEN = '⟦SECRET:(?:[A-Z0-9_]{1,32}:)?(?:[A-Z0-9]{12}|REDACTED)⟧'
// A variable reference a shell expands: $NAME, ${NAME}, ${NAME:-…}, ${#NAME}.
const REFERENCE = String.raw`\$\{?[#!]?(CCMP_[A-Za-z0-9_]*)`

/** Whether the text holds a name of the masker's form or a token that stands for no value. */
export function holdsPlaceholder(text: string): boolean {
  return new RegExp(PLACEHOLDER + '|' + TOKEN).test(text)
}

/** The CCMP_ variables a shell command reads, and the tokens in it that stand for no value, each once. */
export function references(command: string): { readonly names: readonly string[]; readonly tokens: readonly string[] } {
  const names = new Set<string>()
  for (const found of command.matchAll(new RegExp(REFERENCE, 'g'))) names.add(found[1] ?? '')
  const tokens = new Set<string>()
  for (const found of command.matchAll(new RegExp(TOKEN, 'g'))) tokens.add(found[0])
  return { names: [...names], tokens: [...tokens] }
}

/** One way to find secrets, with the label its names carry. */
export type Detector =
  | { readonly kind: 'literal'; readonly label: string; readonly value: string }
  | { readonly kind: 'pattern'; readonly label: string; readonly pattern: RE2JS; readonly group: 0 | 1 }

/** The own keys with each key a key variable gave, under its label, longest first. */
export function withEnvKeys(ownKeys: readonly OwnKey[], variables: readonly LabelledVariable[]): readonly OwnKey[] {
  const fromEnv = variables.flatMap(({ label, variable }) => {
    const { key } = variable
    return key === null ? [] : [{ label, value: key.reveal() }]
  })
  if (fromEnv.length === 0) return ownKeys
  return [...ownKeys, ...fromEnv].sort((a, b) => b.value.length - a.value.length)
}

/**
 * The detectors in the order they run: the pack's own keys by value, longest
 * first, whatever their shape; the gate's formats; then each extra pattern,
 * matched whole.
 */
export function detectors(ownKeys: readonly OwnKey[], extraPatterns: readonly RE2JS[]): readonly Detector[] {
  return [
    ...ownKeys.map((key): Detector => ({ kind: 'literal', ...key })),
    ...FORMATS.map((format): Detector => ({ kind: 'pattern', ...format })),
    ...extraPatterns.map((pattern): Detector => ({ kind: 'pattern', label: PATTERN_LABEL, pattern, group: 0 })),
  ]
}

function literalSpans(text: string, value: string): readonly Span[] {
  const found: Span[] = []
  if (value === '') return found
  for (let at = text.indexOf(value); at >= 0; at = text.indexOf(value, at + value.length)) found.push([at, at + value.length])
  return found
}

function spans(text: string, detector: Detector): readonly Span[] {
  switch (detector.kind) {
    case 'literal':
      return literalSpans(text, detector.value)
    case 'pattern':
      return formatSpans(text, detector.pattern, detector.group)
    default: {
      const unknown: never = detector
      return unknown
    }
  }
}

/** The text cut into runs, each a placeholder or token, or the plain text between two. */
function runs(text: string): readonly (readonly [isPlaceholder: boolean, text: string])[] {
  const found: (readonly [boolean, string])[] = []
  let at = 0
  for (const match of text.matchAll(new RegExp(PLACEHOLDER + '|' + TOKEN, 'g'))) {
    found.push([false, text.slice(at, match.index)], [true, match[0]])
    at = match.index + match[0].length
  }
  found.push([false, text.slice(at)])
  return found
}

/** A name, the HMAC tag of the value it stands for, and the label of the detector that first found it. */
export type Binding = { readonly name: string; readonly tag: string; readonly label: string }

type Entry = Binding & { value: string | null }

/** Restored text, and the names and tokens left in it that stand for no value here. */
export type Restored = { readonly text: string; readonly missing: readonly string[] }

/**
 * Masks secrets as names and puts their values back, for one conversation.
 * Values live in this object and in the process environment, never on disk.
 * A load starts from the bindings (name, tag, label: no value) kept with the
 * conversation, each without a value until fill or mask gives it the value
 * its tag names, and from the names the conversation shows, which are never
 * minted again. So a name never stands for a second value, and a secret read
 * again after a resume gets back its name.
 */
export class Masker {
  readonly #key: Uint8Array
  readonly #detectors: readonly Detector[]
  readonly #minLength: number
  readonly #showLabels: boolean
  readonly #byName = new Map<string, Entry>()
  readonly #byTag = new Map<string, Entry>()
  readonly #byValue = new Map<string, Entry>()
  // Names the conversation shows with no binding here: never minted again.
  readonly #reserved: ReadonlySet<string>
  // Names minted or given a value by masking since takeUnsaved, with the value.
  readonly #unsaved = new Map<string, string>()

  constructor(
    key: Uint8Array,
    found: readonly Detector[],
    settings: { readonly minLength: number; readonly showLabels: boolean },
    bound: readonly Binding[] = [],
    reserved: Iterable<string> = [],
  ) {
    this.#key = key
    this.#detectors = found
    this.#minLength = settings.minLength
    this.#showLabels = settings.showLabels
    this.#reserved = new Set(reserved)
    for (const binding of bound) {
      if (this.#byName.has(binding.name) || this.#byTag.has(binding.tag)) continue
      const entry: Entry = { ...binding, value: null }
      this.#byName.set(entry.name, entry)
      this.#byTag.set(entry.tag, entry)
    }
  }

  /**
   * The text with each secret replaced by its name. Names stay whole:
   * detection sees only the text between them. Values this masker holds go
   * first, by value, so a value printed without the context its format needs
   * (a bearer token without "Bearer") is masked too. Then the detectors run in
   * order, again until nothing changes, because a name can open a word
   * boundary that a format needs.
   */
  mask(text: string): string {
    let current = text
    for (;;) {
      let next = this.#maskHeld(current)
      for (const detector of this.#detectors) {
        next = this.#maskOutside(next, (part) => spans(part, detector).filter(([start, end]) => [...part.slice(start, end)].length >= this.#minLength), detector.label)
      }
      if (next === current) return current
      current = next
    }
  }

  /** Whether masking would change the text, found without minting a name. */
  holdsSecret(text: string): boolean {
    return runs(text).some(
      ([isPlaceholder, part]) =>
        !isPlaceholder &&
        (this.#held().some((entry) => entry.value !== null && part.includes(entry.value)) ||
          this.#detectors.some((detector) => spans(part, detector).some(([start, end]) => [...part.slice(start, end)].length >= this.#minLength))),
    )
  }

  /** The value a name stands for here, or null. */
  valueOf(name: string): string | null {
    return this.#byName.get(name)?.value ?? null
  }

  /**
   * Gives a bound name back its value after a reload, when the value's tag is
   * the name's: the process environment outlives the module. False otherwise.
   */
  fill(name: string, value: string): boolean {
    const entry = this.#byName.get(name)
    if (entry === undefined || entry.value !== null || this.#byValue.has(value) || tagOf(this.#key, value) !== entry.tag) return false
    entry.value = value
    this.#byValue.set(value, entry)
    return true
  }

  /** The text with each name's value put back, and each name or token that has none here. */
  restore(text: string): Restored {
    const missing: string[] = []
    let restored = ''
    let at = 0
    for (const found of text.matchAll(new RegExp(PLACEHOLDER + '|' + TOKEN, 'g'))) {
      const name = found[1] ?? found[2]
      const value = name === undefined ? null : this.valueOf(name)
      if (value === null) missing.push(found[0])
      restored += text.slice(at, found.index) + (value ?? found[0])
      at = found.index + found[0].length
    }
    return { text: restored + text.slice(at), missing }
  }

  /** Every name bound here, with or without a value: what is kept with the conversation. */
  bindings(): readonly Binding[] {
    return [...this.#byName.values()].map(({ name, tag, label }) => ({ name, tag, label }))
  }

  /** The names minted or given a value by masking since the last call, with their values, for the environment. */
  takeUnsaved(): readonly (readonly [name: string, value: string])[] {
    const unsaved = [...this.#unsaved]
    this.#unsaved.clear()
    return unsaved
  }

  #held(): readonly Entry[] {
    return [...this.#byValue.values()].sort((a, b) => (b.value?.length ?? 0) - (a.value?.length ?? 0))
  }

  #maskHeld(text: string): string {
    return this.#held().reduce((current, entry) => (entry.value === null ? current : this.#maskOutside(current, (part) => literalSpans(part, entry.value ?? ''), entry.label)), text)
  }

  #maskOutside(text: string, find: (part: string) => readonly Span[], label: string): string {
    return runs(text)
      .map(([isPlaceholder, part]) => (isPlaceholder ? part : this.#maskPlain(part, find(part), label)))
      .join('')
  }

  #maskPlain(text: string, found: readonly Span[], label: string): string {
    let masked = ''
    let at = 0
    for (const [start, end] of found) {
      const { name } = this.#entryFor(text.slice(start, end), label)
      masked += text.slice(at, start) + (NAME_CHAR.test(text.charAt(end)) ? '${' + name + '}' : '$' + name)
      at = end
    }
    return masked + text.slice(at)
  }

  #entryFor(value: string, label: string): Entry {
    const known = this.#byValue.get(value)
    if (known !== undefined) return known
    // As omp2 does, a tag another value holds is retried with the attempt appended.
    let tag = tagOf(this.#key, value)
    for (let attempt = 1; ; attempt += 1) {
      const bound = this.#byTag.get(tag)
      if (bound === undefined) break
      if (bound.value === null) {
        // A name bound before this load, for the value this tag names.
        bound.value = value
        this.#byValue.set(value, bound)
        this.#unsaved.set(bound.name, value)
        return bound
      }
      tag = tagOf(this.#key, value + '\x00' + attempt)
    }
    const prefix = this.#showLabels ? 'CCMP_' + label + '_' : 'CCMP_'
    let number = 1
    while (this.#byName.has(prefix + number) || this.#reserved.has(prefix + number)) number += 1
    const entry: Entry = { name: prefix + number, tag, label, value }
    this.#byName.set(entry.name, entry)
    this.#byTag.set(tag, entry)
    this.#byValue.set(value, entry)
    this.#unsaved.set(entry.name, value)
    return entry
  }
}

/**
 * The tools besides Bash, which has a hook of its own, whose results a Code
 * Mode script receives before any row is stored and that carry local text: a
 * script's file().text() raises Read, and its tools.Grep, tools.Glob and
 * tools.LSP calls their own names (docs/spikes.md S8). Grep and Glob are named
 * by pattern, since the tool types Claude Code lays may not list them.
 */
export const RESULT_TOOLS: RegExp = /^(?:Read|Grep|Glob|LSP)$/

// Keys whose strings are base64 bytes, never text: Read's image and PDF, an image block's data, a notebook output's image.
const BINARY_KEYS: ReadonlySet<string> = new Set(['base64', 'data', 'image_data'])

/**
 * A tool's result record with every text in it masked, or the record itself
 * when nothing changed. Bytes pass as they are: strings under a base64 key,
 * and a Bash record's stdout while its isImage is set.
 */
export function maskRecord(record: unknown, mask: (text: string) => string): unknown {
  if (typeof record === 'string') return mask(record)
  if (Array.isArray(record)) {
    const items = record.map((item) => maskRecord(item, mask))
    return items.some((item, index) => item !== record[index]) ? items : record
  }
  if (typeof record !== 'object' || record === null) return record
  const holdsImage = 'isImage' in record && record.isImage === true
  let isChanged = false
  const entries = Object.entries(record).map(([key, value]): readonly [string, unknown] => {
    if (BINARY_KEYS.has(key) || (holdsImage && key === 'stdout')) return [key, value]
    const masked = maskRecord(value, mask)
    if (masked !== value) isChanged = true
    return [key, masked]
  })
  return isChanged ? Object.fromEntries(entries) : record
}

/** Whether a tool's structured record holds a secret anywhere in its text. */
export function recordHoldsSecret(record: unknown, masker: Masker): boolean {
  if (typeof record === 'string') return masker.holdsSecret(record)
  if (Array.isArray(record)) return record.some((item) => recordHoldsSecret(item, masker))
  if (typeof record === 'object' && record !== null) return Object.values(record).some((item) => recordHoldsSecret(item, masker))
  return false
}

/**
 * A command with an export line ahead of it for each name the pack could not
 * set: the value single-quoted, so the shell reads it as data, and the
 * command's own text unchanged.
 */
export function withExports(command: string, values: readonly (readonly [name: string, value: string])[]): string {
  return values.map(([name, value]) => 'export ' + name + "='" + value.replaceAll("'", "'\\''") + "'\n").join('') + command
}

/** The file tools whose content gets values back, innermost, before they run. */
export const FILE_TOOLS: readonly ['Edit', 'Write', 'NotebookEdit'] = ['Edit', 'Write', 'NotebookEdit']

export type FileCall = Extract<ToolCallInput, { readonly tool: (typeof FILE_TOOLS)[number] }>

/** The fields a file call's values go back into: file content, never a path. */
export function restoredFields(call: FileCall): readonly string[] {
  switch (call.tool) {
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

export type CallRestoration = { readonly kind: 'restored'; readonly call: FileCall } | { readonly kind: 'refused'; readonly reason: string }

/** The call with its values put back, or a refusal naming each name or token that has none here. */
export function restoreCall(call: FileCall, masker: Masker): CallRestoration {
  const missing = new Set<string>()
  const restore = (text: string): string => {
    const restored = masker.restore(text)
    for (const item of restored.missing) missing.add(item)
    return restored.text
  }
  let restored: FileCall
  switch (call.tool) {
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
  return missing.size === 0 ? { kind: 'restored', call: restored } : { kind: 'refused', reason: refusal([...missing], masker.bindings().map(({ name }) => name)) }
}

const NAMED = 3

function listed(items: readonly string[]): string {
  const named = items.slice(0, NAMED).join(', ')
  return items.length > NAMED ? named + ' and ' + (items.length - NAMED) + ' more' : named
}

/**
 * Why a call was refused: names with no value here, and tokens that stand for
 * none. A refused name that runs on past a bound one (`$CCMP_1abc`) gets the
 * ${NAME} form, since reading the secret again would give the same name.
 */
export function refusal(missing: readonly string[], bound: readonly string[] = []): string {
  const tokens = missing.filter((item) => item.startsWith('⟦'))
  const names = missing.filter((item) => !item.startsWith('⟦'))
  const parts = ['Secret masking refused this call.']
  if (names.length > 0) {
    parts.push(
      listed(names) +
        (names.length === 1 ? ' holds' : ' hold') +
        ' no secret in this session, as after a restart. Read the secret from its source again to get a name that works.',
    )
  }
  for (const item of names) {
    const name = item.replace(/^\$\{?/, '').replace(/\}$/, '')
    const prefix = bound.filter((known) => name.startsWith(known) && name !== known).sort((a, b) => b.length - a.length)[0]
    if (prefix !== undefined) parts.push(item + ' reads as one longer name: write ${' + prefix + '}' + name.slice(prefix.length) + '.')
  }
  if (tokens.length > 0) parts.push(listed(tokens) + (tokens.length === 1 ? ' stands' : ' stand') + ' for no value.')
  return parts.join(' ')
}

/**
 * Whether rows that come in by this door are masked. Every door whose text
 * the transcript keeps or the model reads is; a door the engine adds stops
 * this switch from compiling until someone decides it.
 */
export function masksDoor(door: SessionAppendDoor): boolean {
  switch (door) {
    // The person's words, and the queue record that keeps a typed message raw.
    case 'prompt':
    case 'queue':
    // A command's rows: a slash command's text and ! shell output.
    case 'command':
    // The model's text: it reads it back next turn, and it can hold a value it worked out.
    case 'response':
    // What tools, deliveries, the engine and hooks hand the model.
    case 'tool-result':
    case 'tool-message':
    case 'delivery':
    case 'attachment':
    case 'hook-context':
    // Plugins' rows, a compaction's summary, and notices the transcript keeps.
    case 'note':
    case 'compaction':
    case 'notice':
      return true
    default: {
      const unknown: never = door
      return unknown
    }
  }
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

// The bindings kept with the conversation in $.state (lasts: 'transcript'):
// names, tags and labels, never a value. The transcript file holds them, and
// whoever can edit the file can change them, so they parse by their version
// on the way in, as every value read across versions does.
const NAME_GRAMMAR = String.raw`CCMP_(?:[A-Z0-9_]+_)?[0-9]+`
const KeptNames = v.variant('version', [
  v.object({
    version: v.literal(1),
    names: v.pipe(
      v.array(
        v.object({
          name: v.pipe(v.string(), v.regex(new RegExp('^' + NAME_GRAMMAR + '$'))),
          tag: v.pipe(v.string(), v.regex(/^[A-Z0-9]{12}$/)),
          label: v.pipe(v.string(), v.regex(/^[A-Z0-9_]{1,32}$/)),
        }),
      ),
      v.maxLength(1024),
    ),
  }),
])

/** The bindings as the conversation keeps them. */
export function keptNames(names: readonly Binding[]): { readonly version: 1; readonly names: readonly Binding[] } {
  return { version: 1, names }
}

/** The bindings a kept value holds: none when nothing was kept, null for a value of no form this version reads. */
export function namesFromKept(value: unknown): readonly Binding[] | null {
  if (value === undefined) return []
  const parsed = v.safeParse(KeptNames, value)
  return parsed.success ? parsed.output.names : null
}

/** The names of the masker's form that a text shows, each once. */
export function namesIn(text: string): readonly string[] {
  const found = new Set<string>()
  for (const match of text.matchAll(/CCMP_[A-Za-z0-9_]*/g)) if (new RegExp('^' + NAME_GRAMMAR + '$').test(match[0])) found.add(match[0])
  return [...found]
}
