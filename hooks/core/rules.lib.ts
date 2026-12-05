import * as v from '../vendor/valibot/index.mjs'
import { RE2JS } from '../vendor/re2js/index.js'

// omp-format rule files: Markdown with a YAML frontmatter, as @oh-my-pi/pi-coding-agent
// 19.4.3 reads them (src/capability/rule.ts, src/export/ttsr.ts,
// src/export/ttsr-scope.ts, src/modes/controllers/omfg-rule.ts; MIT, commit
// cadb3e7), rewritten here:
// - The frontmatter is a strict YAML subset (readFrontmatter). Anything outside
//   it skips the file with its line and reason. omp repairs what it can.
// - Conditions are RE2 patterns, so a match takes linear time. A pattern RE2
//   cannot compile (a lookaround, a \u escape) skips the file.
// - astCondition is unsupported. A rule with a condition loads without it, with
//   a note; one it would leave untriggered or ungated is skipped.
// - A scope token, interrupt mode or repeat mode that omp would ignore skips
//   the file.

export const INTERRUPT_MODES = ['never', 'prose-only', 'tool-only', 'always'] as const
export const REPEAT_MODES = ['once', 'after-gap', 'always'] as const
export type InterruptMode = (typeof INTERRUPT_MODES)[number]
export type RepeatMode = (typeof REPEAT_MODES)[number]

type FieldsBase = {
  /** The file's name without ".md". The frontmatter's name key is not read. */
  readonly name: string
  readonly description: string | null
  /** RE2 patterns. A pattern rule fires on a match; a judged rule asks its question only of output one matches, or of all when there are none. */
  readonly conditions: readonly string[]
  /** omp scope tokens; none means omp's default: prose and every tool, not reasoning. */
  readonly scope: readonly string[]
  /** Path globs. While there are any, a rule reads only a tool call with a path one matches, never prose. */
  readonly globs: readonly string[]
  /** Lowercased agent-name globs; none means every agent. "main" is the top-level session. */
  readonly agents: readonly string[]
  /** The rule's own interrupt mode, or null for the feature's setting. */
  readonly interruptMode: InterruptMode | null
  /** The rule's own repeat mode, or null for the feature's setting. */
  readonly repeatMode: RepeatMode | null
  /** The text a match reminds the model of: trimmed, lines ending in "\n". Never empty. */
  readonly body: string
}

/** A rule as plain data: what serializeRule writes and parseRule reads back. A pattern rule has at least one condition. */
export type RuleFields = (FieldsBase & { readonly kind: 'pattern' }) | (FieldsBase & { readonly kind: 'judged'; readonly question: string })

/** One tool scope token: a tool name (lowercased) or any tool, and a path glob or any path. */
export type ToolScope = { readonly tool: string | null; readonly path: RE2JS | null }

/** Where a rule reads, from its scope tokens. */
export type Scope = {
  readonly text: boolean
  readonly thinking: boolean
  readonly anyTool: boolean
  readonly tools: readonly ToolScope[]
}

/** A loaded rule: its fields, its file, and each pattern and glob compiled. */
export type Rule = RuleFields & {
  /** The rule file, absolute. */
  readonly path: string
  /** The conditions compiled, index for index. */
  readonly patterns: readonly RE2JS[]
  readonly where: Scope
  readonly pathGlobs: readonly RE2JS[]
  readonly agentGlobs: readonly RE2JS[]
}

/**
 * What parseRule makes of a file:
 * - rule: a rule, with a note when part of it is unsupported;
 * - disabled: its frontmatter sets enabled: false;
 * - inert: a valid omp rule with no condition, astCondition or question, which only omp's rulebook reads;
 * - skipped: the reason it cannot load.
 */
export type Parsed =
  | { readonly kind: 'rule'; readonly rule: Rule; readonly note: string | null }
  | { readonly kind: 'disabled' }
  | { readonly kind: 'inert' }
  | { readonly kind: 'skipped'; readonly reason: string }

/** What a rule is checked against: prose, reasoning, or one tool call with its paths. agent is "main" for the top-level session, else the subagent's type. */
export type Target =
  | { readonly source: 'text' | 'thinking'; readonly agent: string }
  | { readonly source: 'tool'; readonly tool: string; readonly paths: readonly string[]; readonly agent: string }

type Read<T> = { readonly ok: true; readonly value: T } | { readonly ok: false; readonly reason: string }
const ok = <T>(value: T): Read<T> => ({ ok: true, value })
const no = (reason: string): Read<never> => ({ ok: false, reason })

// --- The frontmatter: a strict YAML subset.

type Scalar = string | boolean | null
type Value = Scalar | readonly Scalar[]

// With the s flag, so a value may hold U+2028 or U+2029, which YAML does not end a line at.
const KEY = /^([A-Za-z_][A-Za-z0-9_-]*):(?:[ \t]+(.*))?$/s
const ITEM = /^([ \t]*)-(?:[ \t]+(.*))?$/s
const SKIP = /^[ \t]*(?:#.*)?$/s
const TRUE = new Set(['true', 'True', 'TRUE'])
const FALSE = new Set(['false', 'False', 'FALSE'])
const NULL = new Set(['null', 'Null', 'NULL', '~'])
const ESCAPES: ReadonlyMap<string, string> = new Map([
  ['0', '\0'], ['a', '\x07'], ['b', '\b'], ['t', '\t'], ['\t', '\t'], ['n', '\n'], ['v', '\v'], ['f', '\f'], ['r', '\r'],
  ['e', '\x1b'], [' ', ' '], ['"', '"'], ['/', '/'], ['\\', '\\'], ['N', '\x85'], ['_', '\xa0'], ['L', '\u{2028}'], ['P', '\u{2029}'],
])
const HEX_ESCAPES: ReadonlyMap<string, number> = new Map([['x', 2], ['u', 4], ['U', 8]])

/** kebab-case keys read as camelCase, as omp reads them: interrupt-mode is interruptMode. */
const camel = (key: string): string => key.replace(/-([a-z])/g, (_, letter: string) => letter.toUpperCase())

function typed(plain: string): Scalar {
  if (TRUE.has(plain)) return true
  if (FALSE.has(plain)) return false
  return NULL.has(plain) ? null : plain
}

/** Why a plain value cannot start as it does, or null. YAML reads these starts as other syntax. */
function badStart(text: string): string | null {
  const first = text[0] ?? ''
  if (first === '{') return 'a {…} mapping is not read'
  if (first === '|' || first === '>') return 'block scalars (| and >) are not read; put the value on one line, in quotes'
  if (first === '&' || first === '*' || first === '!') return 'anchors, aliases and tags (&, *, !) are not read; quote the value'
  if (first === '%' || first === '@' || first === '\x60') return 'a value cannot start with %, @ or a backtick; quote it'
  if (first === ',' || first === ']' || first === '}') return 'a value cannot start with a comma, ] or }; quote it'
  if (/^[-?:](?:[ \t]|$)/.test(text)) return 'a value cannot start with "- ", "? " or ": "; quote it'
  return null
}

/** A quoted value opening at text[start], and the index after its closing quote. */
function quoted(text: string, start: number): Read<{ readonly value: string; readonly end: number }> {
  const quote = text[start]
  let value = ''
  let at = start + 1
  while (at < text.length) {
    const char = text[at] ?? ''
    if (quote === "'") {
      if (char === "'") {
        if (text[at + 1] !== "'") return ok({ value, end: at + 1 })
        value += "'"
        at += 2
        continue
      }
      value += char
      at += 1
      continue
    }
    if (char === '"') return ok({ value, end: at + 1 })
    if (char !== '\\') {
      value += char
      at += 1
      continue
    }
    const code = text[at + 1] ?? ''
    const simple = ESCAPES.get(code)
    if (simple !== undefined) {
      value += simple
      at += 2
      continue
    }
    const digits = HEX_ESCAPES.get(code)
    const hex = digits === undefined ? '' : text.slice(at + 2, at + 2 + digits)
    if (digits === undefined || hex.length !== digits || !/^[0-9A-Fa-f]+$/.test(hex)) return no('has an unknown escape \\' + code)
    const point = Number.parseInt(hex, 16)
    if (point > 0x10ffff) return no('has an escape past U+10FFFF')
    value += digits === 4 ? String.fromCharCode(point) : String.fromCodePoint(point)
    at += 2 + digits
  }
  return no('opens a quote that does not close on its line')
}

/** After a value: nothing, or a comment after a space. */
const isEnd = (rest: string): boolean => /^(?:[ \t]*|[ \t]+#.*)$/s.test(rest)

// A plain [ ] item, read where lastIndex is set, so a long list costs one pass.
const PLAIN_ITEM = /[^,\][{}]*/y

/** One [a, "b", 'c'] list on one line. */
function flowList(text: string): Read<readonly Scalar[]> {
  const items: Scalar[] = []
  let at = 1
  for (;;) {
    while (text[at] === ' ' || text[at] === '\t') at += 1
    const char = text[at]
    if (char === undefined) return no('opens a [ list that does not close on its line')
    if (char === ']') break
    if (char === '[' || char === '{') return no('nests a list or mapping inside [ ], which is not read')
    if (char === '"' || char === "'") {
      const item = quoted(text, at)
      if (!item.ok) return item
      items.push(item.value.value)
      at = item.value.end
    } else {
      PLAIN_ITEM.lastIndex = at
      const plain = PLAIN_ITEM.exec(text)?.[0] ?? ''
      if (/[ \t]#/.test(plain)) return no('opens a [ list that does not close on its line')
      const item = plain.trim()
      if (item === '') return no('has an empty item in its [ ] list')
      const bad = badStart(item)
      if (bad !== null) return no(bad)
      if (/:(?:[ \t]|$)/.test(item)) return no('has a key: value pair inside [ ], which is not read')
      items.push(typed(item))
      at += plain.length
    }
    while (text[at] === ' ' || text[at] === '\t') at += 1
    if (text[at] === ',') {
      at += 1
      continue
    }
    if (text[at] === ']') break
    return no(text[at] === undefined ? 'opens a [ list that does not close on its line' : 'needs a comma or ] after a list item')
  }
  return isEnd(text.slice(at + 1)) ? ok(items) : no('has text after its closing ]')
}

/** The value after "key: " on one line: a quoted or plain scalar, or a [ ] list. */
function inlineValue(text: string): Read<Value> {
  const first = text[0]
  if (first === '"' || first === "'") {
    const read = quoted(text, 0)
    if (!read.ok) return read
    return isEnd(text.slice(read.value.end)) ? ok(read.value.value) : no('has text after its closing quote')
  }
  if (first === '[') return flowList(text)
  const bad = badStart(text)
  if (bad !== null) return no(bad)
  // A plain value ends at a comment. omp's repair reads "a: b" in one as text, and so does this.
  const comment = /[ \t]#/.exec(text)
  return ok(typed((comment === null ? text : text.slice(0, comment.index)).trim()))
}

/**
 * Reads the lines between the --- markers: "key: value" lines at column 0,
 * each value a plain, '…' or "…" scalar or a [ ] list on its line, or a "- item"
 * list on the lines below an empty value; comment and blank lines anywhere.
 * true, false and null (and ~) read as YAML reads them, numbers as text.
 * Anything else names its line; first is the file line of lines[0].
 */
function readFrontmatter(lines: readonly string[], first: number): Read<Readonly<Record<string, Value>>> {
  const record = new Map<string, Value>()
  let at = 0
  while (at < lines.length) {
    const line = lines[at] ?? ''
    const where = 'line ' + (first + at) + ' '
    if (SKIP.test(line)) {
      at += 1
      continue
    }
    const pair = KEY.exec(line)
    if (pair === null) return no(where + (/^[ \t]/.test(line) ? 'is indented outside a list; nested values are not read' : 'is not "key: value"'))
    const key = camel(pair[1] ?? '')
    if (record.has(key)) return no(where + 'repeats the key ' + key)
    const rest = pair[2] ?? ''
    at += 1
    if (rest !== '' && !rest.startsWith('#')) {
      const value = inlineValue(rest)
      if (!value.ok) return no(where + value.reason)
      record.set(key, value.value)
      continue
    }
    const items: Scalar[] = []
    let indent: string | null = null
    while (at < lines.length) {
      const next = lines[at] ?? ''
      if (SKIP.test(next)) {
        at += 1
        continue
      }
      const item = ITEM.exec(next)
      if (item === null) break
      const here = 'line ' + (first + at) + ' '
      if (indent !== null && item[1] !== indent) return no(here + 'does not line up with the list item above')
      indent = item[1] ?? ''
      const text = item[2] ?? ''
      if (text.startsWith('[') || /^-(?:[ \t]|$)/.test(text)) return no(here + 'nests a list inside a list, which is not read')
      const value = text === '' || text.startsWith('#') ? ok(null) : inlineValue(text)
      if (!value.ok) return no(here + value.reason)
      const scalar = value.value
      if (Array.isArray(scalar)) return no(here + 'nests a list inside a list, which is not read')
      items.push(typeof scalar === 'object' ? null : scalar)
      at += 1
    }
    record.set(key, items.length === 0 ? null : items)
  }
  return ok(Object.fromEntries(record))
}

// --- The frontmatter's fields, checked with Valibot.

const text = (key: string) => v.nullish(v.string(key + ' must be text'))
const texts = (key: string) => v.nullish(v.union([v.string(), v.array(v.string())], key + ' must be text or a list of text'))

const Frontmatter = v.object({
  enabled: v.nullish(v.boolean('enabled must be true or false')),
  description: text('description'),
  condition: texts('condition'),
  ttsr_trigger: texts('ttsr_trigger'),
  ttsrTrigger: texts('ttsrTrigger'),
  astCondition: texts('astCondition'),
  question: text('question'),
  scope: texts('scope'),
  globs: texts('globs'),
  agents: texts('agents'),
  interruptMode: v.nullish(v.picklist(INTERRUPT_MODES, 'interruptMode must be one of: ' + INTERRUPT_MODES.join(', '))),
  repeatMode: v.nullish(v.picklist(REPEAT_MODES, 'repeatMode must be one of: ' + REPEAT_MODES.join(', '))),
})
type Frontmatter = v.InferOutput<typeof Frontmatter>

/** A field's entries, trimmed, without blanks or repeats, in order. */
function entries(value: string | readonly string[] | null | undefined): string[] {
  const list = value === null || value === undefined ? [] : typeof value === 'string' ? [value] : value
  return [...new Set(list.map((item) => item.trim()).filter((item) => item !== ''))]
}

/** Splits at commas outside (), [], {} and quotes, as omp splits scope and agents. */
function splitTokens(value: string): string[] {
  const tokens: string[] = []
  let current = ''
  let depth = 0
  let quote: string | null = null
  let previous = ''
  for (const char of value) {
    if (quote !== null) {
      if (char === quote && previous !== '\\') quote = null
    } else if (char === '"' || char === "'") quote = char
    else if (char === '(' || char === '[' || char === '{') depth += 1
    else if (char === ')' || char === ']' || char === '}') depth = Math.max(0, depth - 1)
    else if (char === ',' && depth === 0) {
      tokens.push(current.trim())
      current = ''
      previous = char
      continue
    }
    current += char
    previous = char
  }
  tokens.push(current.trim())
  return tokens.filter((token) => token !== '')
}

const splitAll = (items: readonly string[]): string[] => [...new Set(items.flatMap(splitTokens))]

/** A condition that looks like a file glob ("*.rs"), which omp reads as a scope (isLikelyFileGlob). */
function isFileGlob(token: string): boolean {
  if (/[\\^$+|()]/.test(token) || !/[?*[\]{}]/.test(token)) return false
  return token.includes('/') || /^\*\.[^\s/]+$/.test(token)
}

/** One character as an RE2 literal: ASCII punctuation escaped, the rest as is. */
const literal = (char: string): string => (/^[!-\/:-@[-\x60{-~]$/.test(char) ? '\\' + char : char)

/**
 * A glob as an RE2 pattern for a whole-string match: * and ? within one path
 * segment, a "**" segment across any number of them, [...] and [!...] classes,
 * {a,b} alternatives, and a backslash to escape.
 */
function compileGlob(glob: string): Read<RE2JS> {
  let source = ''
  let depth = 0
  let at = 0
  while (at < glob.length) {
    const char = glob[at] ?? ''
    if (char === '\\') {
      const next = glob[at + 1]
      if (next === undefined) return no('ends with a backslash')
      source += literal(next)
      at += 2
    } else if (char === '*') {
      const isSegment = (at === 0 || glob[at - 1] === '/') && glob[at + 1] === '*'
      if (isSegment && glob[at + 2] === '/') {
        source += '(?:[^/]*/)*'
        at += 3
      } else if (isSegment && at + 2 === glob.length) {
        source += '.*'
        at += 2
      } else {
        source += '[^/]*'
        at += glob[at + 1] === '*' ? 2 : 1
      }
    } else if (char === '[') {
      const negate = glob[at + 1] === '!' || glob[at + 1] === '^'
      const start = at + (negate ? 2 : 1)
      let end = glob[start] === ']' ? start + 1 : start
      while (end < glob.length && glob[end] !== ']') end += glob[end] === '\\' ? 2 : 1
      if (end >= glob.length) return no('has a [ class that does not close')
      let body = ''
      for (let index = start; index < end; index += 1) {
        const member = glob[index] ?? ''
        if (member === '\\') {
          index += 1
          body += literal(glob[index] ?? '')
        } else body += member === '-' ? '-' : literal(member)
      }
      source += (negate ? '[^/' : '[') + body + ']'
      at = end + 1
    } else if (char === '{') {
      depth += 1
      source += '(?:'
      at += 1
    } else if (char === '}' && depth > 0) {
      depth -= 1
      source += ')'
      at += 1
    } else {
      source += char === ',' && depth > 0 ? '|' : char === '?' ? '[^/]' : literal(char)
      at += 1
    }
  }
  if (depth > 0) return no('has a { that does not close')
  try {
    return ok(RE2JS.compile(source))
  } catch (error) {
    return no('is not a usable glob (' + (error instanceof Error ? error.message : String(error)) + ')')
  }
}

/** A path matches a glob whole, or by its last segment, once each backslash is a slash (omp's matchesRulePathGlob). */
function pathMatches(glob: RE2JS, paths: readonly string[]): boolean {
  return paths.some((raw) => {
    const path = raw.replaceAll('\\', '/')
    const name = path.slice(path.lastIndexOf('/') + 1)
    return glob.matches(path) || (name !== path && glob.matches(name))
  })
}

const TOOL_TOKEN = /^(?:(tool)(?::([a-z0-9_-]+))?|([a-z0-9_-]+))(?:\(([^)]+)\))?$/i
const DEFAULT_SCOPE: Scope = { text: true, thinking: false, anyTool: true, tools: [] }

/** omp's scope tokens: text, thinking, tool or toolcall, tool:<name> or <name>, each of the last two with an optional (<path glob>). */
function readScope(tokens: readonly string[]): Read<Scope> {
  if (tokens.length === 0) return ok(DEFAULT_SCOPE)
  let isText = false
  let isThinking = false
  let isAnyTool = false
  const tools: ToolScope[] = []
  for (const token of tokens) {
    const word = token.toLowerCase()
    if (word === 'text') isText = true
    else if (word === 'thinking') isThinking = true
    else if (word === 'tool' || word === 'toolcall') isAnyTool = true
    else {
      const match = TOOL_TOKEN.exec(token)
      if (match === null) return no('scope ' + JSON.stringify(token) + ' is not text, thinking, tool, tool:<name> or <name>, with an optional (<path glob>)')
      const name = match[1] === undefined ? match[3] : match[2]
      const glob = match[4]?.trim() ?? ''
      const path = glob === '' ? ok(null) : compileGlob(glob)
      if (!path.ok) return no('scope ' + JSON.stringify(token) + ': its path glob ' + path.reason)
      if (name === undefined && path.value === null) isAnyTool = true
      else tools.push({ tool: name === undefined ? null : name.toLowerCase(), path: path.value })
    }
  }
  return ok({ text: isText, thinking: isThinking, anyTool: isAnyTool, tools })
}

function compileAll(kind: string, items: readonly string[], compile: (item: string) => Read<RE2JS>): Read<readonly RE2JS[]> {
  const compiled: RE2JS[] = []
  for (const [index, item] of items.entries()) {
    const read = compile(item)
    if (!read.ok) return no(kind + ' ' + (index + 1) + ' ' + read.reason)
    compiled.push(read.value)
  }
  return ok(compiled)
}

function compilePattern(source: string): Read<RE2JS> {
  try {
    return ok(RE2JS.compile(source))
  } catch (error) {
    return no('is not an RE2 pattern (' + (error instanceof Error ? error.message : String(error)) + ')')
  }
}

/** The rule, a note, or why it cannot load, from frontmatter Valibot has checked. */
function build(name: string, path: string, body: string, fm: Frontmatter): Parsed {
  if (fm.enabled === false) return { kind: 'disabled' }
  const inferred: string[] = []
  const conditions: string[] = []
  for (const token of entries(fm.condition ?? fm.ttsr_trigger ?? fm.ttsrTrigger)) {
    if (isFileGlob(token)) inferred.push('tool:edit(' + token + ')', 'tool:write(' + token + ')')
    else conditions.push(token)
  }
  if (conditions.length === 0 && inferred.length > 0) conditions.push('.*')
  const question = fm.question?.trim() ?? ''
  const hasAst = entries(fm.astCondition).length > 0
  if (question === '' && conditions.length === 0) {
    return hasAst ? { kind: 'skipped', reason: 'astCondition is unsupported, and the rule has no condition or question' } : { kind: 'inert' }
  }
  if (hasAst && conditions.length === 0) {
    return { kind: 'skipped', reason: 'astCondition is unsupported, and without it the question would be asked of all output in scope' }
  }
  if (body === '') return { kind: 'skipped', reason: 'the rule has no text after its frontmatter' }

  const scope = [...new Set([...splitAll(entries(fm.scope)), ...inferred])]
  // Spaces around the commas of a {a, b} group go, as omp drops them; split and joined, so a long run costs one pass.
  const agents = [...new Set(splitAll(entries(fm.agents)).map((agent) => agent.split(',').map((part) => part.trim()).join(',').toLowerCase()))]
  const globs = entries(fm.globs)
  const patterns = compileAll('condition', conditions, compilePattern)
  if (!patterns.ok) return { kind: 'skipped', reason: patterns.reason }
  const where = readScope(scope)
  if (!where.ok) return { kind: 'skipped', reason: where.reason }
  const pathGlobs = compileAll('glob', globs, compileGlob)
  if (!pathGlobs.ok) return { kind: 'skipped', reason: pathGlobs.reason }
  const agentGlobs = compileAll('agent', agents, compileGlob)
  if (!agentGlobs.ok) return { kind: 'skipped', reason: agentGlobs.reason }

  const base: FieldsBase = {
    name,
    description: fm.description ?? null,
    conditions,
    scope,
    globs,
    agents,
    interruptMode: fm.interruptMode ?? null,
    repeatMode: fm.repeatMode ?? null,
    body,
  }
  const compiled = { path, patterns: patterns.value, where: where.value, pathGlobs: pathGlobs.value, agentGlobs: agentGlobs.value }
  const rule: Rule = question === '' ? { ...base, kind: 'pattern', ...compiled } : { ...base, kind: 'judged', question, ...compiled }
  return { kind: 'rule', rule, note: hasAst ? 'astCondition is unsupported; its condition still applies' : null }
}

const MARKER = /^---[ \t]*$/

/**
 * Reads one rule file. The name is the file's, without ".md". A file with no
 * frontmatter is inert, as omp reads it. One whose frontmatter never closes,
 * leaves the subset, or gives a field the wrong type is skipped with its reason.
 */
export function parseRule(path: string, text: string): Parsed {
  const name = path.slice(path.lastIndexOf('/') + 1).replace(/\.md$/, '')
  const lines = text.replace(/^\u{FEFF}/u, '').replace(/\r\n?/g, '\n').split('\n')
  if (!MARKER.test(lines[0] ?? '')) return { kind: 'inert' }
  const close = lines.findIndex((line, index) => index > 0 && MARKER.test(line))
  if (close < 0) return { kind: 'skipped', reason: 'the frontmatter opened on line 1 never closes with ---' }
  const record = readFrontmatter(lines.slice(1, close), 2)
  if (!record.ok) return { kind: 'skipped', reason: record.reason }
  const fm = v.safeParse(Frontmatter, record.value)
  if (!fm.success) return { kind: 'skipped', reason: fm.issues[0].message }
  return build(name, path, lines.slice(close + 1).join('\n').trim(), fm.output)
}

const quote = (item: string): string => JSON.stringify(item)
const list = (items: readonly string[]): string => '[' + items.map(quote).join(', ') + ']'

/**
 * The rule file for the fields, in the format parseRule reads, each text
 * JSON-quoted, which YAML reads the same. For fields parseRule returned,
 * parseRule("<dir>/<name>.md", serializeRule(fields)) returns the same fields.
 */
export function serializeRule(fields: RuleFields): string {
  const lines = ['---']
  if (fields.description !== null) lines.push('description: ' + quote(fields.description))
  if (fields.conditions.length > 0) lines.push('condition: ' + list(fields.conditions))
  switch (fields.kind) {
    case 'pattern':
      break
    case 'judged':
      lines.push('question: ' + quote(fields.question))
      break
    default: {
      const unknown: never = fields
      return unknown
    }
  }
  if (fields.scope.length > 0) lines.push('scope: ' + list(fields.scope))
  if (fields.globs.length > 0) lines.push('globs: ' + list(fields.globs))
  if (fields.agents.length > 0) lines.push('agents: ' + list(fields.agents))
  if (fields.interruptMode !== null) lines.push('interruptMode: ' + fields.interruptMode)
  if (fields.repeatMode !== null) lines.push('repeatMode: ' + fields.repeatMode)
  lines.push('---', '', fields.body, '')
  return lines.join('\n')
}

/**
 * Whether the rule reads this output, as omp's TTSR scope decides: its agents
 * admit the agent; with globs, the output is a tool call with a path one
 * matches; and its scope admits the source: a tool by its name, in any case,
 * and by a path where the token has a glob. Pass each path both as the tool
 * gave it and relative to the project root, so "src/**" can match.
 */
export function applies(rule: Rule, target: Target): boolean {
  const agent = target.agent.trim().toLowerCase()
  if (rule.agentGlobs.length > 0 && !rule.agentGlobs.some((glob) => glob.matches(agent))) return false
  switch (target.source) {
    case 'text':
      return rule.pathGlobs.length === 0 && rule.where.text
    case 'thinking':
      return rule.pathGlobs.length === 0 && rule.where.thinking
    case 'tool': {
      if (rule.pathGlobs.length > 0 && !rule.pathGlobs.some((glob) => pathMatches(glob, target.paths))) return false
      if (rule.where.anyTool) return true
      const tool = target.tool.trim().toLowerCase()
      return rule.where.tools.some((scope) => (scope.tool === null || scope.tool === tool) && (scope.path === null || pathMatches(scope.path, target.paths)))
    }
    default: {
      const unknown: never = target
      return unknown
    }
  }
}
