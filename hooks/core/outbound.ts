import { RE2JS } from '../vendor/re2js/index.js'

type Rule = { readonly pattern: RE2JS; readonly placeholder: string }

const rule = (label: string, source: string): Rule => ({
  pattern: RE2JS.compile(source),
  placeholder: `⟦SECRET:${label}:REDACTED⟧`,
})

// A word boundary that also holds after an escape: JSON's \n, \r, \t or \uXXXX, or a URL's %XX.
const LEFT = String.raw`(?:^|[^A-Za-z0-9_]|\\[nrt]|\\u[0-9A-Fa-f]{4}|%[0-9A-Fa-f]{2})`
const LINE = String.raw`[A-Za-z0-9+/=]+(?:\r?\n|(?:\\r)?\\n)`
const BEGIN = String.raw`-----BEGIN[ A-Z0-9]*PRIVATE KEY(?: BLOCK)?-----`
const END = String.raw`-----END[ A-Z0-9]*PRIVATE KEY(?: BLOCK)?-----`

// Outermost first, so a token that holds another rule's match goes whole.
// A pattern with a group redacts the group and keeps the text before it.
const RULES: readonly Rule[] = [
  // A block cut short still goes: a BEGIN with no END runs to the end of the
  // text, and an END with no BEGIN takes the key lines above it.
  rule('PRIVATE_KEY', `${BEGIN}(?:[\\s\\S]*?${END}|[\\s\\S]*)|(?:${LINE})*[A-Za-z0-9+/=]*${END}`),
  rule('BEARER_TOKEN', `(?i)${LEFT}bearer[ \\t]+([A-Za-z0-9_.~+/=-]{16,})`),
  rule('ANTHROPIC_KEY', `${LEFT}(sk-ant-[A-Za-z0-9_-]{20,})`),
  rule('API_KEY', `${LEFT}(sk-[A-Za-z0-9_-]{20,})`),
  rule('GITHUB_TOKEN', 'gh[pousr]_[A-Za-z0-9]{36,}|github_pat_[A-Za-z0-9_]{22,}'),
  rule('AWS_ACCESS_KEY', '(?:A3T[A-Z0-9]|AKIA|ASIA|ABIA|ACCA)[A-Z0-9]{16}'),
]

function redact(text: string, { pattern, placeholder }: Rule): string {
  // test() runs re2js's fast matcher; the search with groups below is slow.
  if (!pattern.test(text)) return text
  const group = pattern.groupCount() > 0 ? 1 : 0
  const matcher = pattern.matcher(text)
  let sent = ''
  let at = 0
  while (matcher.find()) {
    sent += text.slice(at, matcher.start(group)) + placeholder
    at = matcher.end(group)
  }
  return sent + text.slice(at)
}

/**
 * The text to send off the machine: `text` with every known key and token
 * format replaced by ⟦SECRET:LABEL:REDACTED⟧. It repeats until nothing
 * changes, because a placeholder can open a word boundary a key needed.
 */
export function outbound(text: string): string {
  let current = text
  for (;;) {
    const next = RULES.reduce(redact, current)
    if (next === current) return current
    current = next
  }
}
