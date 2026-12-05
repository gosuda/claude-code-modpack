import * as v from '../vendor/valibot/index.mjs'
import { RE2JS } from '../vendor/re2js/index.js'
import { utf8Length } from '../core/judge.lib'
import { MAX_BYTES } from '../core/rules'
import { parseRule, serializeRule, type RuleFields } from '../core/rules.lib'

// /omfg's pure part: the drafting prompt, the conversation it carries, and
// the check that turns a model's draft into a rule file.
//
// Ported from @oh-my-pi/pi-coding-agent 19.4.3 (MIT, commit cadb3e7):
// src/prompts/system/omfg-user.md and src/modes/controllers/omfg-rule.ts
// (extractGeneratedRuleJson, sanitizeRuleName, the draft's fields and their
// errors, the once-unescaped condition repair). Changed from the source:
// - Conditions are RE2 and astCondition is gone, since the pack's loader
//   reads neither lookarounds nor AST patterns; the examples changed to match.
// - The conversation rides in the prompt, because $.model.complete has no
//   history.
// - The draft is checked by the loader that reads rule files
//   (core/rules.lib.ts), so a rule that would not load is never shown or
//   written.
// - omp's check of a draft against the earlier outputs is not ported.

/** The longest rule name, and so file name, /omfg writes. */
export const MAX_NAME = 64
/** How many characters of each conversation item the prompt carries. */
export const ITEM_MAX = 4_000
/** How many characters of conversation the prompt carries, the newest items first. */
export const CONVERSATION_MAX = 40_000

const MECHANICS: string = [
  '<omfg>',
  'The user is frustrated about recurring agent behavior.',
  'Author ONE rule that would have caught the offending behavior in the conversation below.',
  '',
  'Rule mechanics:',
  '- A rule is a markdown file with YAML frontmatter. Its body is shown to the agent as correction guidance when the rule triggers.',
  '- `scope` is an allowlist of checked outputs:',
  '  - `text` = assistant replies. `tool` = every tool call.',
  '  - `tool:<name>(<glob>)` = one tool, only when its file path matches the glob, e.g. `tool:write(*.rb)`, `tool:edit(*.ts)`. Tool names are Claude Code\'s, in lower case: `write`, `edit`, `notebookedit`, `bash`.',
  '- edit/write calls are checked as the source text they write; other tool calls as JSON-serialized arguments.',
  '- Two trigger kinds:',
  '  - `condition`: RE2 regular expressions, matched against the output. RE2 has no lookaround and no backreferences. A match on a tool call can stop the call before it runs.',
  '  - `question`: a natural-language yes/no question a small classifier answers after the output completes. Never interrupts: the offending output already took effect, and the body arrives later as a warning. Costs a classifier call per in-scope output.',
  '',
  'Trigger choice:',
  '- You MUST prefer `condition`. It is exact, free, and can stop a tool call before damage.',
  '- Use `question` ONLY when no pattern can catch the behavior without false positives: semantic claims, tone, reasoning quality, intent (e.g. "claims tests pass without running them").',
  '- `question` MUST be answerable from the output alone; yes MUST mean the rule is violated.',
  '- With `question`, you SHOULD add a `condition` prefilter when the offending output always contains some literal cue: the question is then asked only when the cue appears.',
  '',
  'Output contract:',
  '- Emit exactly one JSON object and nothing else.',
  '- JSON fields: `name`, `description`, `scope`, `body`, and at least one of `condition`, `question`.',
  '- `name` MUST be kebab-case.',
  '- `description` MUST be a one-line summary.',
  '- `condition`: string or string array. `question`: one string.',
  '- Triggers MUST catch the specific offending assistant output in the conversation below.',
  '- Escape regex backslashes for JSON exactly once: use `"\\\\beval\\\\s*\\\\("`, NEVER `"\\\\\\\\beval\\\\\\\\s*\\\\\\\\("`.',
  '- Keep triggers precise; NEVER use broad catch-alls.',
  '- `scope` MUST be a string or string array, as narrow as the complaint allows. NEVER use `tool, text` unless the same bad behavior occurred in both tool calls and prose.',
  '- Code complaints SHOULD use file-specific tool scopes: Ruby written through `write` → `tool:write(*.rb)`, not bare `tool` or `text`.',
  '- `body` MUST be markdown guidance explaining the right behavior concisely.',
  '- The caller assembles YAML frontmatter. NEVER emit markdown frontmatter or a fenced code block around the JSON.',
  '',
  'Example shapes:',
  '{',
  '  "name": "go-no-ioutil",',
  '  "description": "Use os and io instead of the deprecated io/ioutil package",',
  '  "condition": "\\\\bioutil\\\\.",',
  '  "scope": ["tool:edit(*.go)", "tool:write(*.go)"],',
  '  "body": "`io/ioutil` is deprecated. Use `os.ReadFile`, `os.WriteFile`, `io.ReadAll` and `os.MkdirTemp`."',
  '}',
  '{',
  '  "name": "no-unverified-test-claims",',
  '  "description": "Never claim tests pass without having run them",',
  '  "condition": "(?i)tests? (pass|are passing|succeed)",',
  '  "question": "Does the reply claim tests pass without showing they were actually run in this conversation?",',
  '  "scope": "text",',
  '  "body": "Only report test results you observed. Run the tests, or say they were not run."',
  '}',
].join('\n')

/** What one draft request carries. Feedback names the failed drafts and the person's changes; previous is the last draft. */
export type DraftInput = {
  readonly complaint: string
  readonly conversation: string
  readonly feedback: readonly string[]
  readonly previous: string | null
}

/** The prompt for one draft: omp's omfg-user.md with the conversation added. */
export function draftPrompt(input: DraftInput): string {
  const parts = [
    MECHANICS,
    '',
    'Conversation, oldest first; each item cut to ' + ITEM_MAX + ' characters:',
    '<conversation>',
    input.conversation === '' ? '(empty)' : input.conversation,
    '</conversation>',
    '',
    'Complaint:',
    input.complaint,
  ]
  if (input.feedback.length > 0) {
    parts.push(
      '',
      'Failed attempts or requested amendments so far:',
      input.feedback.join('\n\n'),
      '',
      'Latest candidate:',
      input.previous ?? '(none)',
      '',
      'Regenerate one corrected rule. Fix the listed validation failures or user amendment. NEVER repeat failed scopes or triggers.',
    )
  }
  parts.push('</omfg>')
  return parts.join('\n')
}

/** One transcript row as $.session.messages() gives it: the fields the excerpt reads. */
export type Row = {
  readonly role: 'user' | 'assistant'
  readonly text: string
  readonly toolUses: readonly { readonly tool: string; readonly input: Readonly<Record<string, unknown>> }[]
}

const cut = (text: string): string => (text.length > ITEM_MAX ? text.slice(0, ITEM_MAX) + ' [cut]' : text)

/**
 * The rows as the prompt's conversation: each text as "[role] text", each
 * tool call as "[assistant called Tool] {input as JSON}", oldest first,
 * keeping the newest items that fit CONVERSATION_MAX. Each item passes
 * `mask` (the outbound gate) before it is cut, so no cut leaves part of a
 * secret; a mask that throws makes this throw.
 */
export function renderConversation(rows: readonly Row[], mask: (text: string) => string): string {
  const items: string[] = []
  for (const row of rows) {
    if (row.text.trim() !== '') items.push(cut(mask('[' + row.role + '] ' + row.text.trim())))
    for (const use of row.toolUses) items.push(cut(mask('[assistant called ' + use.tool + '] ' + JSON.stringify(use.input))))
  }
  const kept: string[] = []
  let size = 0
  for (const item of items.toReversed()) {
    if (size + item.length > CONVERSATION_MAX) break
    kept.push(item)
    size += item.length + 2
  }
  return kept.toReversed().join('\n\n')
}

/** The JSON object in a reply: inside a fenced block when there is one, else the first balanced {...}. */
export function extractJson(text: string): string | null {
  const trimmed = text.trim()
  const fenced = /```(?:json)?\s*([\s\S]*?)```/i.exec(trimmed)?.[1]
  return (fenced === undefined ? null : balancedObject(fenced)) ?? balancedObject(trimmed)
}

function balancedObject(text: string): string | null {
  const start = text.indexOf('{')
  if (start < 0) return null
  let depth = 0
  let inString = false
  let isEscaped = false
  for (let index = start; index < text.length; index += 1) {
    const char = text[index]
    if (inString) {
      if (isEscaped) isEscaped = false
      else if (char === '\\') isEscaped = true
      else if (char === '"') inString = false
    } else if (char === '"') inString = true
    else if (char === '{') depth += 1
    else if (char === '}') {
      depth -= 1
      if (depth === 0) return text.slice(start, index + 1)
    }
  }
  return null
}

/** omp's sanitizeRuleName, cut to MAX_NAME: lowercase letters, digits, "-" and "_". */
export function ruleName(raw: string): string {
  return raw
    .trim()
    .toLowerCase()
    .replace(/["'`]/g, '')
    .replace(/[^a-z0-9_-]+/g, '-')
    .replace(/-+/g, '-')
    .replace(/^[-_]+|[-_]+$/g, '')
    .slice(0, MAX_NAME)
    .replace(/[-_]+$/, '')
}

// A text or a list of texts, trimmed, without blanks or repeats; omp's stringArrayField.
const List = v.pipe(
  v.union([v.string(), v.array(v.string())], 'must be a string or an array of strings'),
  v.transform((value) => [...new Set((typeof value === 'string' ? [value] : value).map((item) => item.trim()).filter((item) => item !== ''))]),
)
const Optional = v.optional(v.string('must be a string'))

// The draft's fields as omp reads them, its aliases desc and cond included. Other fields are ignored.
const DraftFields = v.object({
  name: Optional,
  description: Optional,
  desc: Optional,
  condition: v.optional(List),
  cond: v.optional(List),
  question: Optional,
  scope: v.optional(List),
  body: Optional,
})

/** A draft that reads as a rule file: its name, the file's text, and the kind of rule it holds. */
export type Draft = { readonly kind: 'draft'; readonly name: string; readonly text: string; readonly rule: RuleFields['kind'] }

/** A draft, or why there is none. `candidate` is what to show the model on a retry. */
export type Drafted = Draft | { readonly kind: 'refused'; readonly reason: string; readonly candidate: string }

/** A condition as it compiles in RE2, or once-unescaped when only that form compiles (omp's normalizeConditionRegex). */
function condition(source: string): { readonly source: string } | { readonly reason: string } {
  const compiles = (pattern: string): string | null => {
    try {
      RE2JS.compile(pattern)
      return null
    } catch (error) {
      return error instanceof Error ? error.message : String(error)
    }
  }
  const failed = compiles(source)
  if (failed === null) return { source }
  const unescaped = source.replace(/\\\\/g, '\\')
  if (unescaped !== source && compiles(unescaped) === null) return { source: unescaped }
  return { reason: 'condition ' + JSON.stringify(source) + ' is not an RE2 pattern: ' + failed }
}

const text = (value: string | undefined): string => value?.trim() ?? ''

/**
 * Reads a model's reply as a rule for `folder`: the JSON object, its
 * fields, the name, the conditions, then the file serializeRule writes, which
 * parseRule must read back as the same kind of rule within the loader's MAX_BYTES.
 * So the text returned is the file written, and the loader will read it.
 */
export function readDraft(reply: string, folder: string): Drafted {
  const json = extractJson(reply)
  const refused = (reason: string): Drafted => ({ kind: 'refused', reason, candidate: json ?? reply.trim() })
  if (json === null) return refused('the reply holds no JSON object')
  let payload: unknown
  try {
    payload = JSON.parse(json)
  } catch (error) {
    return refused('the JSON is not valid: ' + (error instanceof Error ? error.message : String(error)))
  }
  const parsed = v.safeParse(DraftFields, payload)
  if (!parsed.success) {
    const issue = parsed.issues[0]
    return refused((v.getDotPath(issue) ?? 'a field') + ' ' + issue.message)
  }
  const draft = parsed.output
  const name = ruleName(draft.name ?? '')
  if (name === '') return refused('the name must hold a letter or a digit')
  const description = text(draft.description ?? draft.desc).replace(/\s+/g, ' ')
  if (description === '') return refused('the draft needs a non-empty description')
  const question = text(draft.question)
  const raw = draft.condition ?? draft.cond ?? []
  if (raw.length === 0 && question === '') return refused('the draft needs a condition or a question')
  const scope = draft.scope ?? []
  if (scope.length === 0) return refused('the draft needs at least one scope')
  const body = text(draft.body?.replace(/\r\n?/g, '\n'))
  if (body === '') return refused('the draft needs a non-empty body')
  const conditions: string[] = []
  for (const source of raw) {
    const read = condition(source)
    if ('reason' in read) return refused(read.reason)
    if (!conditions.includes(read.source)) conditions.push(read.source)
  }

  const base = { name, description, conditions, scope, globs: [], agents: [], interruptMode: null, repeatMode: null, body }
  const fields: RuleFields = question === '' ? { ...base, kind: 'pattern' } : { ...base, kind: 'judged', question }
  const file = serializeRule(fields)
  if (utf8Length(file) > MAX_BYTES) return refused('the rule file would be larger than ' + MAX_BYTES / 1024 + ' KiB')
  const loaded = parseRule(folder + '/' + name + '.md', file)
  switch (loaded.kind) {
    case 'rule':
      return loaded.rule.kind === fields.kind ? { kind: 'draft', name, text: file, rule: fields.kind } : refused('the rule reads back as another kind')
    case 'skipped':
      return refused(loaded.reason)
    case 'disabled':
    case 'inert':
      return refused('the rule reads back as ' + loaded.kind)
    default: {
      const unknown: never = loaded
      return unknown
    }
  }
}
