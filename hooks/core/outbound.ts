// The key and token formats follow each provider's public format and the
// built-in table of dalgona's docs/dal/spec/secrets.md, reimplemented here;
// no dalgona code is copied.

import { RE2JS } from '../vendor/re2js/index.js'
import { SECRET_KEYS } from './features'
import type { EnvKeys } from './key-variable'

/** One known key or token format. A pattern with a group marks the group alone and keeps the text before it. */
export type Format = { readonly label: string; readonly pattern: RE2JS; readonly group: 0 | 1 }

/** Where a match starts and ends in a text. */
export type Span = readonly [start: number, end: number]

const redacted = (label: string): string => `⟦SECRET:${label}:REDACTED⟧`
const format = (label: string, source: string): Format => {
  const pattern = RE2JS.compile(source)
  return { label, pattern, group: pattern.groupCount() > 0 ? 1 : 0 }
}

// A word boundary that also holds after an escape: JSON's \n, \r, \t or \uXXXX, or a URL's %XX.
const LEFT = String.raw`(?:^|[^A-Za-z0-9_]|\\[nrt]|\\u[0-9A-Fa-f]{4}|%[0-9A-Fa-f]{2})`
const LINE = String.raw`[A-Za-z0-9+/=]+(?:\r?\n|(?:\\r)?\\n)`
const BEGIN = String.raw`-----BEGIN[ A-Z0-9]*PRIVATE KEY(?: BLOCK)?-----`
const END = String.raw`-----END[ A-Z0-9]*PRIVATE KEY(?: BLOCK)?-----`

// Outermost first, so a token that holds another format's match goes whole.
// Secret masking finds secrets with these formats too, through spans.
export const FORMATS: readonly Format[] = [
  // A block cut short still goes: a BEGIN with no END runs to the end of the
  // text, and an END with no BEGIN takes the key lines above it.
  format('PRIVATE_KEY', `${BEGIN}(?:[\\s\\S]*?${END}|[\\s\\S]*)|(?:${LINE})*[A-Za-z0-9+/=]*${END}`),
  // RFC 6750's token68 after spaces, tabs or a URL's %20. The token ends with its "=" padding,
  // so a "Bearer" right after it starts a token of its own.
  format('BEARER_TOKEN', `(?i)${LEFT}bearer(?:[ \\t]|%20)+([A-Za-z0-9._~+/-]{16,}=*)`),
  format('ANTHROPIC_KEY', `${LEFT}(sk-ant-[A-Za-z0-9_-]{20,})`),
  format('API_KEY', `${LEFT}(sk-[A-Za-z0-9_-]{20,})`),
  format('GITHUB_TOKEN', 'gh[pousr]_[A-Za-z0-9]{36,}|github_pat_[A-Za-z0-9_]{22,}'),
  format('AWS_ACCESS_KEY', '(?:A3T[A-Z0-9]|AKIA|ASIA|ABIA|ACCA)[A-Z0-9]{16}'),
]

/** The non-empty spans of a group of the pattern's matches in the text, in order. */
export function spans(text: string, pattern: RE2JS, group: 0 | 1): readonly Span[] {
  // test() runs re2js's fast matcher; the search with groups below is slow.
  if (!pattern.test(text)) return []
  const found: Span[] = []
  const matcher = pattern.matcher(text)
  while (matcher.find()) {
    const start = matcher.start(group)
    const end = matcher.end(group)
    if (start >= 0 && end > start) found.push([start, end])
  }
  return found
}

function redact(text: string, { label, pattern, group }: Format): string {
  let sent = ''
  let at = 0
  for (const [start, end] of spans(text, pattern, group)) {
    sent += text.slice(at, start) + redacted(label)
    at = end
  }
  return sent + text.slice(at)
}

// Repeats until nothing changes, because a placeholder can open a word boundary a key needed.
function redactFormats(text: string): string {
  let current = text
  for (;;) {
    const next = FORMATS.reduce(redact, current)
    if (next === current) return current
    current = next
  }
}

/** Secret masking's masker: each secret it finds becomes the variable name the model sees. */
export type Masker = (text: string) => string

type OwnKey = { readonly value: string; readonly placeholder: string }

/**
 * The one gate for text that leaves the machine. register.ts makes one per
 * load and hands it to every feature's install; a feature passes each text
 * through `redact` as it sends it.
 */
export class Outbound {
  readonly #keys: readonly OwnKey[]
  readonly #env: EnvKeys | null
  #masker: Masker | null = null

  /**
   * Takes each of the pack's key fields that is set, a value parse refused
   * included, and the load's key variables, whose keys join them once read.
   */
  constructor(options: Readonly<Record<string, unknown>>, env: EnvKeys | null = null) {
    this.#env = env
    const keys: OwnKey[] = []
    for (const key of SECRET_KEYS) {
      const raw = options[key]
      const value = typeof raw === 'string' ? raw.trim() : ''
      if (value !== '') keys.push({ value, placeholder: redacted(key.toUpperCase()) })
    }
    // Longest first, so a key that holds another goes whole.
    this.#keys = keys.sort((a, b) => b.value.length - a.value.length)
  }

  /**
   * Secret masking's install hands its masker here while that feature is on.
   * It installs last, so the other features must call `redact` at send time,
   * never at install.
   */
  maskWith(masker: Masker): void {
    this.#masker = masker
  }

  /**
   * The text to send off the machine:
   * 1. The pack's own key values (and each key variable's, once read), whatever their shape, become
   *    ⟦SECRET:<FIELD>:REDACTED⟧. This comes first, so no masker match can
   *    split a key and leave part of it behind.
   * 2. Secret masking's masker, while it is on, so a judge sees the
   *    names the model sees. A masker that throws makes this throw,
   *    and nothing is sent.
   * 3. Every known key and token format becomes ⟦SECRET:LABEL:REDACTED⟧.
   *
   * Own keys are replaced once, outside the repeat of step 3, since a key
   * can occur inside a placeholder.
   */
  redact(text: string): string {
    const fromEnv = (this.#env?.all ?? []).flatMap(({ label, variable }) => {
      const { key } = variable
      return key === null ? [] : [{ value: key.reveal(), placeholder: redacted(label) }]
    })
    const keys = fromEnv.length === 0 ? this.#keys : [...this.#keys, ...fromEnv].sort((a, b) => b.value.length - a.value.length)
    const withoutKeys = keys.reduce((current, key) => current.split(key.value).join(key.placeholder), text)
    return redactFormats(this.#masker === null ? withoutKeys : this.#masker(withoutKeys))
  }
}
