import type { ToolSpec } from 'claude-code'
import * as v from '../vendor/valibot/index.mjs'
import type { Settings } from '../core/config'

// Pure logic of Priority review: the diff a review reads, how its files are
// shared among reviewers, what a reviewer reads and submits, and the merged
// report. The wiring is priority-review.ts.
//
// Ported from @oh-my-pi/pi-coding-agent 19.4.3 (MIT; NOTICE): the diff parser,
// its excluded paths and the reviewer count from
// src/extensibility/custom-commands/bundled/review/diff.ts, the path parser
// from src/utils/git-diff-paths.ts, the reviewer's guidance and the shape of a
// review from src/prompts/agents/reviewer.md. Changed from the source: one
// review_submit call carries the whole review, where omp yields it in
// sections (src/tools/yield.ts); files are shared among reviewers here by
// path order and size, where omp asks the main model to group them; a
// reviewer reads its share of the diff from its task and has no shell; the
// reviews are merged here into one verdict.

export type Priority = Settings['priority_review']['minPriority']
export const PRIORITIES: readonly Priority[] = ['P0', 'P1', 'P2', 'P3']

// Diff.

/** One hunk's header: where it starts on each side and how many lines it spans. */
export type Hunk = { readonly oldStart: number; readonly oldLines: number; readonly newStart: number; readonly newLines: number }

/** One changed file: its path (the new one, or the old one for a deletion), its section of the patch, and its counts. */
export type DiffFile = {
  readonly path: string
  readonly diff: string
  readonly added: number
  readonly removed: number
  readonly hunks: readonly Hunk[]
}

/** A changed file no reviewer reads, and why. */
export type Excluded = { readonly path: string; readonly reason: string; readonly added: number; readonly removed: number }

export type Snapshot = { readonly files: readonly DiffFile[]; readonly excluded: readonly Excluded[] }

// omp's list: lock files, generated and vendored files, and binaries.
const EXCLUDED: readonly { readonly pattern: RegExp; readonly reason: string }[] = [
  { pattern: /\.lock$/, reason: 'lock file' },
  { pattern: /-lock\.(json|yaml|yml)$/, reason: 'lock file' },
  { pattern: /package-lock\.json$/, reason: 'lock file' },
  { pattern: /pnpm-lock\.yaml$/, reason: 'lock file' },
  { pattern: /\.min\.(js|css)$/, reason: 'minified' },
  { pattern: /\.generated\./, reason: 'generated' },
  { pattern: /\.snap$/, reason: 'snapshot' },
  { pattern: /\.map$/, reason: 'source map' },
  { pattern: /^dist\//, reason: 'build output' },
  { pattern: /^build\//, reason: 'build output' },
  { pattern: /^out\//, reason: 'build output' },
  { pattern: /node_modules\//, reason: 'vendor' },
  { pattern: /vendor\//, reason: 'vendor' },
  { pattern: /\.(png|jpg|jpeg|gif|ico|webp|avif)$/i, reason: 'image' },
  { pattern: /\.(woff|woff2|ttf|eot|otf)$/i, reason: 'font' },
  { pattern: /\.(pdf|zip|tar|gz|rar|7z)$/i, reason: 'binary' },
]

const HUNK = /^@@ -(\d+)(?:,(\d+))? \+(\d+)(?:,(\d+))? @@/

/**
 * Reads a patch as `git diff` writes it with --src-prefix=a/ and
 * --dst-prefix=b/: each file's section, path, counts and hunks. Files on
 * omp's excluded list go to `excluded`.
 */
export function parseDiff(patch: string): Snapshot {
  const files: DiffFile[] = []
  const excluded: Excluded[] = []
  for (const section of patch.split(/^(?=diff --git )/m)) {
    if (!section.startsWith('diff --git ')) continue
    const diff = section.replace(/\r?\n$/, '')
    const { oldPath, newPath } = sectionPaths(diff)
    const path = newPath ?? oldPath
    if (path === null) continue
    const { added, removed, hunks } = rows(diff)
    const reason = EXCLUDED.find((entry) => entry.pattern.test(path))?.reason
    if (reason === undefined) files.push({ path, diff, added, removed, hunks })
    else excluded.push({ path, reason, added, removed })
  }
  return { files, excluded }
}

function rows(diff: string): { readonly added: number; readonly removed: number; readonly hunks: readonly Hunk[] } {
  const hunks: Hunk[] = []
  let added = 0
  let removed = 0
  for (const line of diff.split('\n')) {
    const hunk = HUNK.exec(line)
    if (hunk !== null) {
      hunks.push({
        oldStart: Number(hunk[1]),
        oldLines: hunk[2] === undefined ? 1 : Number(hunk[2]),
        newStart: Number(hunk[3]),
        newLines: hunk[4] === undefined ? 1 : Number(hunk[4]),
      })
      continue
    }
    // Before the first hunk, "--- a/x" and "+++ b/x" name the files.
    if (hunks.length === 0) continue
    if (line.startsWith('+')) added += 1
    else if (line.startsWith('-')) removed += 1
  }
  return { added, removed, hunks }
}

// Paths: git C-quotes a path that holds a quote, a backslash or a control
// character (core.quotePath=false leaves other bytes as they are).

const ESCAPES: Readonly<Record<string, string>> = { '"': '"', '\\': '\\', a: '\x07', b: '\b', f: '\f', n: '\n', r: '\r', t: '\t', v: '\x0b' }
const ENCODER = new TextEncoder()
const DECODER = new TextDecoder()

/** A C-quoted path token ("...", octal UTF-8 escapes included) decoded; any other token as it is. */
export function decodePath(token: string): string {
  if (!(token.length >= 2 && token.startsWith('"') && token.endsWith('"'))) return token
  const bytes: number[] = []
  const body = token.slice(1, -1)
  let index = 0
  while (index < body.length) {
    const character = String.fromCodePoint(body.codePointAt(index) ?? 0)
    index += character.length
    if (character !== '\\') {
      bytes.push(...ENCODER.encode(character))
      continue
    }
    const escaped = body[index]
    if (escaped === undefined) break
    index += 1
    const decoded = ESCAPES[escaped]
    if (decoded !== undefined) {
      bytes.push(...ENCODER.encode(decoded))
      continue
    }
    if (/[0-7]/.test(escaped)) {
      let octal = escaped
      while (octal.length < 3 && /[0-7]/.test(body[index] ?? '')) {
        octal += body[index]
        index += 1
      }
      bytes.push(Number.parseInt(octal, 8))
      continue
    }
    bytes.push(...ENCODER.encode(escaped))
  }
  return DECODER.decode(Uint8Array.from(bytes))
}

function sidePath(token: string): string | null {
  const decoded = decodePath(token)
  if (decoded === '' || decoded === '/dev/null') return null
  const stripped = decoded.replace(/^[ab]\//, '')
  return stripped === '' ? null : stripped
}

/** The quoted token at `offset`, and where the text after it starts. */
function quotedToken(text: string, offset: number): { readonly token: string; readonly next: number } | null {
  if (text[offset] !== '"') return null
  let index = offset + 1
  let isEscaped = false
  while (index < text.length) {
    const character = text[index]
    index += 1
    if (character === '"' && !isEscaped) return { token: text.slice(offset, index), next: index }
    isEscaped = character === '\\' && !isEscaped
  }
  return null
}

/** The two path tokens of a "diff --git" header; a name may hold spaces, so the split whose sides name the same path wins. */
function headerTokens(rest: string): readonly [string, string] | null {
  if (rest.startsWith('"')) {
    const left = quotedToken(rest, 0)
    if (left === null || rest[left.next] !== ' ') return null
    const right = rest.slice(left.next + 1)
    if (right.startsWith('"')) {
      const quoted = quotedToken(right, 0)
      return quoted !== null && quoted.next === right.length ? [left.token, quoted.token] : null
    }
    return right === '' ? null : [left.token, right]
  }
  if (rest.endsWith('"')) {
    let from = 0
    for (;;) {
      const space = rest.indexOf(' "', from)
      if (space < 0) break
      const right = quotedToken(rest, space + 1)
      if (right !== null && right.next === rest.length && space > 0) return [rest.slice(0, space), right.token]
      from = space + 1
    }
  }
  const candidates: (readonly [string, string])[] = []
  for (let from = 0; ; ) {
    const at = rest.indexOf(' b/', from)
    if (at < 0) break
    candidates.push([rest.slice(0, at), rest.slice(at + 1)])
    from = at + 1
  }
  const same = candidates.find(([left, right]) => left.slice(2) === right.slice(2))
  return same ?? candidates[0] ?? null
}

/** A "--- " or "+++ " line's path, without the tab and timestamp git may add. */
function markerPath(payload: string): string | null {
  if (payload.startsWith('"')) {
    const quoted = quotedToken(payload, 0)
    return quoted === null ? null : sidePath(quoted.token)
  }
  const tab = payload.lastIndexOf('\t')
  return sidePath(tab < 0 ? payload : payload.slice(0, tab))
}

/** The old and new path of one section; the rename and marker lines win over the header, as git apply reads them. */
export function sectionPaths(section: string): { readonly oldPath: string | null; readonly newPath: string | null } {
  const lines = section.split('\n')
  const tokens = headerTokens((lines[0] ?? '').slice('diff --git '.length))
  let oldPath = tokens === null ? null : sidePath(tokens[0])
  let newPath = tokens === null ? null : sidePath(tokens[1])
  for (const line of lines.slice(1)) {
    if (line.startsWith('@@') || line === 'GIT binary patch') break
    if (line.startsWith('new file mode ')) oldPath = null
    else if (line.startsWith('deleted file mode ')) newPath = null
    else if (line.startsWith('rename from ')) oldPath = decodePath(line.slice('rename from '.length)) || null
    else if (line.startsWith('rename to ')) newPath = decodePath(line.slice('rename to '.length)) || null
    else if (line.startsWith('--- ')) oldPath = markerPath(line.slice(4))
    else if (line.startsWith('+++ ')) newPath = markerPath(line.slice(4))
  }
  return { oldPath, newPath }
}

// Sharing the files.

const linesOf = (file: DiffFile): number => file.added + file.removed

/**
 * How many reviewers a change gets: omp's rule by changed lines and files,
 * then at most `max`. A change under 100 lines, or of one or two files, gets one.
 */
export function reviewerCount(files: readonly DiffFile[], max: number): number {
  const lines = files.reduce((sum, file) => sum + linesOf(file), 0)
  const count = files.length
  let recommended: number
  if (lines < 100 || count <= 2) recommended = 1
  else if (lines < 500) recommended = Math.min(2, count)
  else if (lines < 2000) recommended = Math.min(4, Math.ceil(count / 3))
  else if (lines < 5000) recommended = Math.min(8, Math.ceil(count / 2))
  else recommended = Math.min(16, count)
  return Math.max(1, Math.min(recommended, max))
}

const byPath = (a: DiffFile, b: DiffFile): number => (a.path < b.path ? -1 : a.path > b.path ? 1 : 0)

/**
 * Shares the files among `count` reviewers (fewer when there are fewer files):
 * in path order, so a folder's files stay together, cut where each share
 * reaches its part of the changed lines. Every share holds at least one file,
 * and every file is in exactly one share.
 */
export function shareFiles(files: readonly DiffFile[], count: number): readonly (readonly DiffFile[])[] {
  const sorted = [...files].sort(byPath)
  const shares = Math.max(1, Math.min(count, sorted.length))
  // Each file weighs at least 1, so a rename or a binary file still counts.
  const total = sorted.reduce((sum, file) => sum + Math.max(1, linesOf(file)), 0)
  const result: DiffFile[][] = []
  let current: DiffFile[] = []
  let sum = 0
  sorted.forEach((file, index) => {
    current.push(file)
    sum += Math.max(1, linesOf(file))
    const filesLeft = sorted.length - index - 1
    const sharesLeft = shares - result.length - 1
    if (sharesLeft === 0) return
    if (filesLeft === sharesLeft || (sum >= (total * (result.length + 1)) / shares && filesLeft >= sharesLeft)) {
      result.push(current)
      current = []
    }
  })
  if (current.length > 0) result.push(current)
  return result
}

// What a reviewer reads.

/** The change under review, as /prio-review read it. */
export type Change = {
  /** The repository's top folder; every path is relative to it. */
  readonly root: string
  /** What is compared, in words: "uncommitted changes (against HEAD 1a2b3c4d5e6f)". */
  readonly range: string
  readonly snapshot: Snapshot
  /** Untracked files, which git diff leaves out; null when git could not list them. */
  readonly untracked: number | null
}

/** Most characters of diff one reviewer's task holds; past it a file shows its hunk headers only. */
export const SHARE_LIMIT = 64_000

/** One reviewer's task: the prompt it starts from, and the files whose diff it got only in part. */
export type Task = { readonly prompt: string; readonly cut: readonly string[] }

const plusMinus = (file: { readonly added: number; readonly removed: number }): string => '+' + file.added + ' −' + file.removed

/**
 * The task of reviewer `index` (from 0) of `shares.length`, with as much of
 * its files' diff as SHARE_LIMIT allows. Reviewers report every priority; the
 * merge leaves out and counts those below the min priority setting.
 */
export function task(change: Change, shares: readonly (readonly DiffFile[])[], index: number): Task {
  const own = shares[index] ?? []
  const others = shares.flatMap((share, at) => (at === index ? [] : share.map((file) => file.path)))
  const shown: string[] = []
  const cut: string[] = []
  let room = SHARE_LIMIT
  for (const file of own) {
    if (file.diff.length <= room) {
      shown.push(file.diff)
      room -= file.diff.length
      continue
    }
    const headers = file.diff.split('\n').filter((line) => HUNK.test(line))
    shown.push('diff of ' + file.path + ' (' + plusMinus(file) + ') left out, as it is too long; its hunks:\n' + headers.join('\n'))
    cut.push(file.path)
  }
  const lines = [
    'Review share ' + (index + 1) + ' of ' + shares.length + ' of a code change, for /prio-review.',
    '',
    'Repository: ' + change.root + '. Paths below are relative to it; Read a file as ' + change.root + '/<path>.',
    'Change: ' + change.range + '.',
    '',
    'Your files:',
    ...own.map((file) => '- ' + file.path + ' (' + plusMinus(file) + ')'),
  ]
  if (others.length > 0) {
    lines.push('', 'Other reviewers have the other ' + others.length + ' changed files: ' + others.slice(0, 40).join(', ') + (others.length > 40 ? ', and more' : '') + '. Read them when a change in your files reaches into them, and report findings in your own files.')
  }
  if (cut.length > 0) lines.push('', 'The diffs of ' + cut.join(', ') + ' are too long to show. Read those files around each hunk listed for them.')
  lines.push('', 'The diff of your files:', '', '<diff>', ...shown, '</diff>')
  return { prompt: lines.join('\n'), cut }
}

/** The reviewer's system prompt: omp's reviewer guidance, for Claude Code's tools and review_submit. */
export const REVIEWER_PROMPT: string = [
  'You review one share of a code change for /prio-review. Find the bugs the author would want fixed before merge.',
  '',
  '<procedure>',
  '1. Read the diff in your task.',
  '2. Read the full context of each changed file with Read. Use Grep and Glob to find callers, consumers and tests.',
  '3. Call mcp__cc-modpack__review_submit once, with every finding and your verdict. If it refuses the call, fix what it names and call it again. Once it accepts, stop.',
  '',
  'You have Read, Grep, Glob and review_submit only: no shell (a script\'s $ fails too), no edits, no builds.',
  '</procedure>',
  '',
  '<criteria>',
  'Report only issues that meet all of these:',
  '- Provable impact: name the code paths it affects; no speculation.',
  '- Actionable: a discrete fix, not "consider improving X".',
  '- Unintentional: clearly not a deliberate design choice.',
  '- Introduced in this change: do not flag bugs that were there before.',
  '- No unstated assumptions about the codebase or the author\'s intent.',
  '- Proportionate rigor: the fix demands no rigor absent elsewhere in the codebase.',
  '</criteria>',
  '',
  '<cross-boundary>',
  'For every type, variant or value the change adds that crosses a function or module boundary (an event, message, command, enum variant, queue item or payload):',
  '1. Find the point on the consuming side that receives or routes it: a switch, router, filter chain, handler registry or loop body.',
  '2. Confirm an explicit branch, or an existing catch-all, handles it correctly.',
  '3. Report a defect where it is silently dropped, ignored or discarded.',
  'The dispatch point is often outside the diff. Read it before you call the producing side correct.',
  '</cross-boundary>',
  '',
  '<priority>',
  '| Level | Criteria | Example |',
  '|---|---|---|',
  '| P0 | Blocks release or operations, with no assumption about input | Data corruption, auth bypass |',
  '| P1 | High; fix in the next cycle | Race condition under load |',
  '| P2 | Medium; fix eventually | Edge case mishandled |',
  '| P3 | Low; nice to have | Suboptimal but correct |',
  '</priority>',
  '',
  '<review>',
  'Each finding:',
  '- title: imperative, at most 80 characters, such as "Handle a null response from the API".',
  '- body: one paragraph: the bug, what triggers it, its impact. Neutral tone. Name the fix in a sentence when it is short.',
  '- priority: P0, P1, P2 or P3.',
  '- confidence: from 0 to 1, how sure you are that it is a real bug.',
  '- file_path: the changed file, as your task names it.',
  '- line_start, line_end: at most 10 lines, overlapping a hunk of the diff, numbered in the file as it is now.',
  '',
  'The verdict:',
  '- overall_correctness: "correct" when you found no bug or blocker, else "incorrect". A P0 or P1 finding makes it "incorrect". Style, docs and nits do not count.',
  '- explanation: one to three plain sentences.',
  '- confidence: from 0 to 1, how sure you are of the verdict.',
  '',
  'Every finding must be anchored in the change and backed by evidence you read.',
  '</review>',
].join('\n')

/**
 * The reviewer's system prompt while Secret masking is on. Its diff and its
 * reads show each secret as a $CCMP_ name, and no agent sees the prompt
 * section that explains the names to the main loop.
 */
export const MASKED_REVIEWER_PROMPT: string = [
  REVIEWER_PROMPT,
  '',
  '<secret-names>',
  'A name of the form $CCMP_<KIND>_<n> or $CCMP_<n>, such as $CCMP_AWS_ACCESS_KEY_1, stands for a secret that Secret masking hides from you, in the diff and in what you read. The file holds the real value. Never report such a name as a bug, a leftover placeholder or a hard-coded value.',
  '</secret-names>',
].join('\n')

const FINDING_PROPERTIES = {
  title: { type: 'string', description: 'Imperative, at most 80 characters.' },
  body: { type: 'string', description: 'One paragraph: the bug, what triggers it, its impact.' },
  priority: { type: 'string', enum: PRIORITIES, description: 'P0 blocks release; P1 fix next cycle; P2 fix eventually; P3 nice to have.' },
  confidence: { type: 'number', minimum: 0, maximum: 1, description: 'How sure you are it is a real bug.' },
  file_path: { type: 'string', description: 'The changed file, as your task names it.' },
  line_start: { type: 'integer', minimum: 1, description: 'First line, in the file as it is now.' },
  line_end: { type: 'integer', minimum: 1, description: 'Last line; at most 10 lines, overlapping a hunk of the diff.' },
}

/** Most findings one review may carry. */
export const MAX_FINDINGS = 50

/** review_submit as the reviewers see it; its schema is in their prompt, and other loops are never offered it. */
export const SUBMIT_DESCRIPTION: string =
  'Submits your review to /prio-review: every finding and your verdict, in one call. A call that does not fit is refused with the reason; fix it and call again. Once it is accepted, stop.'

export const SUBMIT_SCHEMA: NonNullable<ToolSpec['inputSchema']> = {
  type: 'object',
  properties: {
    overall_correctness: { type: 'string', enum: ['correct', 'incorrect'], description: '"correct" when you found no bug or blocker.' },
    explanation: { type: 'string', description: 'One to three plain sentences.' },
    confidence: { type: 'number', minimum: 0, maximum: 1, description: 'How sure you are of the verdict.' },
    findings: {
      type: 'array',
      maxItems: MAX_FINDINGS,
      description: 'Every finding; an empty list when there is none.',
      items: { type: 'object', properties: FINDING_PROPERTIES, required: Object.keys(FINDING_PROPERTIES), additionalProperties: false },
    },
  },
  required: ['overall_correctness', 'explanation', 'confidence', 'findings'],
  additionalProperties: false,
}

// What a reviewer submits: model-written, so each text is bounded and loses its
// control and format characters before it reaches the terminal or the model.

/** One finding, as merged and shown. `path` is relative to the repository's top folder. */
export type Finding = {
  readonly title: string
  readonly body: string
  readonly priority: Priority
  readonly confidence: number
  readonly path: string
  readonly lineStart: number
  readonly lineEnd: number
}

export type Review = {
  readonly verdict: 'correct' | 'incorrect'
  readonly explanation: string
  readonly confidence: number
  readonly findings: readonly Finding[]
}

const stripped = (text: string): string => text.replace(/\r\n?/g, '\n').replace(/\t/g, ' ').replace(/[^\P{Cc}\n]|\p{Cf}/gu, '')
const paragraph = (text: string): string => stripped(text).trim()
const line = (text: string): string => stripped(text).replace(/\s+/g, ' ').trim()

function text(what: string, max: number, shape: (raw: string) => string) {
  return v.pipe(
    v.string(what + ' must be text'),
    v.transform(shape),
    v.nonEmpty(what + ' must not be empty'),
    v.maxLength(max, what + ' must be at most ' + max + ' characters'),
  )
}

function share(what: string) {
  const message = what + ' must be a number from 0 to 1'
  return v.pipe(v.number(message), v.minValue(0, message), v.maxValue(1, message))
}

function lineNumber(what: string) {
  const message = what + ' must be a whole number from 1'
  return v.pipe(v.number(message), v.integer(message), v.minValue(1, message))
}

const FindingInput = v.pipe(
  v.object(
    {
      title: text('title', 120, line),
      body: text('body', 2000, paragraph),
      priority: v.picklist(PRIORITIES, 'priority must be P0, P1, P2 or P3'),
      confidence: share('confidence'),
      file_path: text('file_path', 1024, line),
      line_start: lineNumber('line_start'),
      line_end: lineNumber('line_end'),
    },
    'a finding must be an object with title, body, priority, confidence, file_path, line_start and line_end',
  ),
  v.check((finding) => finding.line_end < 1 || finding.line_end >= finding.line_start, 'line_end must not come before line_start'),
  // Valibot runs these after a failed line number too, so each holds only between valid ones.
  v.check((finding) => finding.line_start < 1 || finding.line_end - finding.line_start < 10, 'a finding covers at most 10 lines'),
)

const SubmissionInput = v.pipe(
  v.object(
    {
      overall_correctness: v.picklist(['correct', 'incorrect'], 'overall_correctness must be "correct" or "incorrect"'),
      explanation: text('explanation', 1000, paragraph),
      confidence: share('confidence'),
      findings: v.pipe(v.array(FindingInput, 'findings must be a list'), v.maxLength(MAX_FINDINGS, 'findings holds at most ' + MAX_FINDINGS + '; keep the most important')),
    },
    'the review must be an object with overall_correctness, explanation, confidence and findings',
  ),
  v.check(
    (review) => review.overall_correctness === 'incorrect' || review.findings.every((finding) => finding.priority === 'P2' || finding.priority === 'P3'),
    'a review with a P0 or P1 finding must say overall_correctness "incorrect"',
  ),
  v.check((review) => review.overall_correctness === 'correct' || review.findings.length > 0, 'a review that says "incorrect" must list the findings that make it so'),
)

/** The changed files a finding may name, with their hunks. */
export type Scope = { readonly root: string; readonly hunks: ReadonlyMap<string, readonly Hunk[]> }

export function scopeOf(change: Change): Scope {
  return { root: change.root, hunks: new Map(change.snapshot.files.map((file) => [file.path, file.hunks])) }
}

const overlaps = (start: number, end: number, from: number, lines: number): boolean => start <= from + Math.max(lines, 1) - 1 && end >= from

/** Whether lines start..end touch a hunk, on either side of the diff. */
function isInHunks(hunks: readonly Hunk[], start: number, end: number): boolean {
  return hunks.some((hunk) => overlaps(start, end, hunk.newStart, hunk.newLines) || overlaps(start, end, hunk.oldStart, hunk.oldLines))
}

function where(path: readonly { readonly key: unknown }[] | undefined): string {
  if (path === undefined) return ''
  return path.map((item) => (typeof item.key === 'number' ? '[' + item.key + ']' : (typeof item.key === 'string' ? '.' + item.key : ''))).join('').replace(/^\./, '') + ': '
}

export type Submission = { readonly kind: 'review'; readonly review: Review } | { readonly kind: 'refused'; readonly reason: string }

/**
 * Reads review_submit's input, which a model wrote, against the change: each
 * finding must name a changed file and touch one of its hunks, a review with
 * a P0 or P1 finding must say "incorrect", and one that says "incorrect" must
 * list a finding. Keys beside the review (the call's own) are ignored. A
 * refusal names every problem found.
 */
export function readSubmission(input: unknown, scope: Scope): Submission {
  const parsed = v.safeParse(SubmissionInput, input)
  if (!parsed.success) {
    // A key the review leaves out reads as missing; Valibot gives it the object's own message.
    const problems = [...new Set(parsed.issues.map((issue) => (issue.input === undefined && issue.path !== undefined ? where(issue.path).replace(/: $/, '') + ' is missing' : where(issue.path) + issue.message)))]
    return { kind: 'refused', reason: problems.join('; ') }
  }
  const problems: string[] = []
  const findings: Finding[] = []
  parsed.output.findings.forEach((finding, index) => {
    const path = relative(scope.root, finding.file_path)
    const hunks = scope.hunks.get(path)
    if (hunks === undefined) {
      problems.push('findings[' + index + '].file_path: ' + JSON.stringify(finding.file_path) + ' is not a changed file of this review; use a path from your task')
      return
    }
    if (!isInHunks(hunks, finding.line_start, finding.line_end)) {
      problems.push('findings[' + index + ']: lines ' + finding.line_start + '-' + finding.line_end + ' of ' + path + ' touch none of its changed hunks; anchor the finding on lines the change touches')
      return
    }
    findings.push({ title: finding.title, body: finding.body, priority: finding.priority, confidence: finding.confidence, path, lineStart: finding.line_start, lineEnd: finding.line_end })
  })
  if (problems.length > 0) return { kind: 'refused', reason: problems.join('; ') }
  const { overall_correctness: verdict, explanation, confidence } = parsed.output
  return { kind: 'review', review: { verdict, explanation, confidence, findings } }
}

/** A path as the diff names it: relative to the root, with no leading "./". */
function relative(root: string, path: string): string {
  const prefix = root.endsWith('/') ? root : root + '/'
  const inside = path.startsWith(prefix) ? path.slice(prefix.length) : path
  return inside.replace(/^(?:\.\/)+/, '')
}

// One review run: a state machine per reviewer. Each starts as 'starting', and
// moves once to 'refused' (it never ran) or 'running', then once to 'ended'.
// A review is taken once, from a running reviewer. The run is done when no
// reviewer is starting or running.

export type ReviewerState =
  | { readonly kind: 'starting' }
  | { readonly kind: 'refused'; readonly reason: string }
  | { readonly kind: 'running'; readonly agentId: string; readonly review: Review | null }
  | { readonly kind: 'ended'; readonly agentId: string; readonly review: Review | null; readonly status: EndStatus }

export type EndStatus = 'completed' | 'failed' | 'stopped'

/** What one reviewer's share came to, for the report. */
export type Outcome = { readonly review: Review } | { readonly review: null; readonly reason: string }

export type Taken = 'taken' | 'again' | 'not-running'

export class Run {
  readonly change: Change
  readonly shares: readonly (readonly DiffFile[])[]
  readonly cut: ReadonlySet<string>
  readonly minPriority: Priority
  readonly scope: Scope
  readonly #states: ReviewerState[]
  // A reviewer can end before its spawn answers; its end waits here for its id.
  readonly #early = new Map<string, EndStatus>()

  constructor(change: Change, shares: readonly (readonly DiffFile[])[], cut: ReadonlySet<string>, minPriority: Priority) {
    this.change = change
    this.shares = shares
    this.cut = cut
    this.minPriority = minPriority
    this.scope = scopeOf(change)
    this.#states = shares.map(() => ({ kind: 'starting' }))
  }

  /** The spawn of reviewer `index` answered with its agent's id. */
  started(index: number, agentId: string): void {
    if (this.#states[index]?.kind !== 'starting') return
    const status = this.#early.get(agentId)
    this.#early.delete(agentId)
    this.#states[index] = status === undefined ? { kind: 'running', agentId, review: null } : { kind: 'ended', agentId, review: null, status }
  }

  /** The spawn of reviewer `index` was refused, or failed, so it never ran. */
  refused(index: number, reason: string): void {
    if (this.#states[index]?.kind === 'starting') this.#states[index] = { kind: 'refused', reason }
  }

  /** Takes a running reviewer's review, once. */
  take(agentId: string, review: Review): Taken {
    const index = this.#indexOf(agentId)
    const state = index < 0 ? undefined : this.#states[index]
    if (state?.kind !== 'running') return 'not-running'
    if (state.review !== null) return 'again'
    this.#states[index] = { ...state, review }
    return 'taken'
  }

  /** The reviewers whose spawn was refused, and why. */
  notStarted(): readonly { readonly index: number; readonly reason: string }[] {
    return this.#states.flatMap((state, index) => (state.kind === 'refused' ? [{ index, reason: state.reason }] : []))
  }

  /** Whether the agent is one of this run's reviewers and still running. */
  isRunning(agentId: string): boolean {
    return this.#states.some((state) => state.kind === 'running' && state.agentId === agentId)
  }

  /**
   * An agent of the reviewer type ended. True when the run claims it: one of
   * its running reviewers, or, while a spawn has not answered, any.
   */
  ended(agentId: string, status: EndStatus): boolean {
    const index = this.#indexOf(agentId)
    const state = index < 0 ? undefined : this.#states[index]
    if (state?.kind === 'running') {
      this.#states[index] = { kind: 'ended', agentId, review: state.review, status }
      return true
    }
    if (state === undefined && this.#states.some((each) => each.kind === 'starting')) {
      this.#early.set(agentId, status)
      return true
    }
    return false
  }

  /** A start that never answered (its command was cut short) counts as refused. */
  abandonStarting(reason: string): void {
    this.#states.forEach((state, index) => {
      if (state.kind === 'starting') this.#states[index] = { kind: 'refused', reason }
    })
  }

  /** The ids of the reviewers still running. */
  running(): readonly string[] {
    return this.#states.flatMap((state) => (state.kind === 'running' ? [state.agentId] : []))
  }

  isDone(): boolean {
    return this.#states.every((state) => state.kind === 'refused' || state.kind === 'ended')
  }

  /** How many reviewers started. */
  startedCount(): number {
    return this.#states.filter((state) => state.kind === 'running' || state.kind === 'ended').length
  }

  /** Each share's outcome, in share order. A reviewer still running counts as having sent no review. */
  outcomes(): readonly Outcome[] {
    return this.#states.map((state) => outcomeOf(state))
  }

  #indexOf(agentId: string): number {
    return this.#states.findIndex((state) => (state.kind === 'running' || state.kind === 'ended') && state.agentId === agentId)
  }
}

function outcomeOf(state: ReviewerState): Outcome {
  switch (state.kind) {
    case 'starting':
      return { review: null, reason: 'it never started' }
    case 'refused':
      return { review: null, reason: 'it was not started: ' + state.reason }
    case 'running':
      return state.review === null ? { review: null, reason: 'it was still running' } : { review: state.review }
    case 'ended':
      if (state.review !== null) return { review: state.review }
      return { review: null, reason: state.status === 'completed' ? 'it ended without calling review_submit' : 'it ' + state.status + ' before calling review_submit' }
    default: {
      const unknownState: never = state
      return unknownState
    }
  }
}

// Merging.

export type Verdict =
  | { readonly kind: 'correct'; readonly confidence: number }
  | { readonly kind: 'incorrect'; readonly confidence: number }
  | { readonly kind: 'incomplete' }

export type Merged = {
  readonly verdict: Verdict
  /** The findings at minPriority or above, most urgent first. */
  readonly findings: readonly Finding[]
  readonly counts: Readonly<Record<Priority, number>>
  /** Findings below minPriority, left out of `findings` and `counts`. */
  readonly dropped: number
}

const rank = (priority: Priority): number => PRIORITIES.indexOf(priority)

function order(a: Finding, b: Finding): number {
  return rank(a.priority) - rank(b.priority) || b.confidence - a.confidence || compare(a.path, b.path) || a.lineStart - b.lineStart || a.lineEnd - b.lineEnd || compare(a.title, b.title) || compare(a.body, b.body)
}

const compare = (a: string, b: string): number => (a < b ? -1 : a > b ? 1 : 0)

/**
 * Merges the reviews. The verdict is "incorrect" when any review says so,
 * with the surest such review's confidence; "correct" only when every share
 * was reviewed and every review says so, with the least sure review's
 * confidence; otherwise "incomplete". Findings below minPriority are counted
 * and left out. The result does not depend on the order of the outcomes.
 */
export function merge(outcomes: readonly Outcome[], minPriority: Priority): Merged {
  const reviews = outcomes.flatMap((outcome) => (outcome.review === null ? [] : [outcome.review]))
  const wrong = reviews.filter((review) => review.verdict === 'incorrect')
  let verdict: Verdict
  if (wrong.length > 0) verdict = { kind: 'incorrect', confidence: Math.max(...wrong.map((review) => review.confidence)) }
  else if (reviews.length > 0 && reviews.length === outcomes.length) verdict = { kind: 'correct', confidence: Math.min(...reviews.map((review) => review.confidence)) }
  else verdict = { kind: 'incomplete' }
  const all = reviews.flatMap((review) => review.findings)
  const findings = all.filter((finding) => rank(finding.priority) <= rank(minPriority)).sort(order)
  const counts: Record<Priority, number> = { P0: 0, P1: 0, P2: 0, P3: 0 }
  for (const finding of findings) counts[finding.priority] += 1
  return { verdict, findings, counts, dropped: all.length - findings.length }
}

// The report.

const fixed = (n: number): string => n.toFixed(2)

function verdictText(merged: Merged, outcomes: readonly Outcome[]): string {
  const { verdict } = merged
  switch (verdict.kind) {
    case 'correct':
      return 'correct, confidence ' + fixed(verdict.confidence)
    case 'incorrect':
      return 'incorrect, confidence ' + fixed(verdict.confidence)
    case 'incomplete': {
      const missing = outcomes.filter((outcome) => outcome.review === null).length
      return 'incomplete: ' + missing + ' of ' + outcomes.length + (outcomes.length === 1 ? ' reviewer' : ' reviewers') + ' sent no review'
    }
    default: {
      const unknownVerdict: never = verdict
      return unknownVerdict
    }
  }
}

function countsText(merged: Merged, minPriority: Priority): string {
  const shown = PRIORITIES.filter((priority) => rank(priority) <= rank(minPriority))
  const counts = shown.map((priority) => priority + ' ' + merged.counts[priority]).join(' · ')
  return merged.dropped === 0 ? counts : counts + ' (' + merged.dropped + ' below ' + minPriority + ' not listed)'
}

const anchor = (finding: Finding): string => finding.path + ':' + finding.lineStart + (finding.lineEnd > finding.lineStart ? '-' + finding.lineEnd : '')

function totals(change: Change): string {
  const { files } = change.snapshot
  const added = files.reduce((sum, file) => sum + file.added, 0)
  const removed = files.reduce((sum, file) => sum + file.removed, 0)
  return files.length + (files.length === 1 ? ' file' : ' files') + ', +' + added + ' −' + removed
}

/**
 * What no reviewer read: excluded files, untracked files, and diffs shown only
 * in part. When reviewers started and none sent a review, the likely cause:
 * outside auto mode review_submit asks, and claude -p refuses what would ask.
 */
function unreviewed(run: Run): readonly string[] {
  const lines: string[] = []
  if (run.startedCount() > 0 && run.outcomes().every((outcome) => outcome.review === null)) {
    lines.push('No reviewer sent a review. Outside auto mode each review_submit call asks for approval, and claude -p refuses it: use auto mode, approve the calls, or allow mcp__cc-modpack__review_submit.')
  }
  const { excluded } = run.change.snapshot
  if (excluded.length > 0) lines.push('Not reviewed: ' + excluded.map((file) => file.path + ' (' + file.reason + ')').join(', ') + '.')
  const { untracked } = run.change
  if (untracked !== null && untracked > 0) lines.push('Not reviewed: ' + untracked + (untracked === 1 ? ' untracked file, which is' : ' untracked files, which are') + ' not in the diff (git add -N includes them).')
  if (run.cut.size > 0) lines.push('Shown in part: ' + [...run.cut].join(', ') + '; the diff was too long, so its reviewer had the hunk headers and the file.')
  return lines
}

/** The whole report, for the model: verdict, counts, each finding with its body, each reviewer's verdict, and what was not reviewed. */
export function reportText(run: Run): string {
  const outcomes = run.outcomes()
  const merged = merge(outcomes, run.minPriority)
  const lines = [
    'Priority review of ' + run.change.range + ' in ' + run.change.root + ': ' + totals(run.change) + ', ' + outcomes.length + (outcomes.length === 1 ? ' reviewer.' : ' reviewers.'),
    'Verdict: ' + verdictText(merged, outcomes) + '.',
    'Findings: ' + countsText(merged, run.minPriority) + '.',
  ]
  merged.findings.forEach((finding, index) => {
    lines.push('', index + 1 + '. [' + finding.priority + '] ' + finding.title, '   ' + anchor(finding) + ' · confidence ' + fixed(finding.confidence), ...finding.body.split('\n').map((row) => '   ' + row))
  })
  lines.push('', 'Reviewers:')
  outcomes.forEach((outcome, index) => {
    const files = (run.shares[index] ?? []).map((file) => file.path).join(', ')
    const head = '- ' + (index + 1) + '/' + outcomes.length + ' (' + files + '): '
    lines.push(outcome.review === null ? head + 'no review, as ' + outcome.reason + '. Its files were not reviewed.' : head + outcome.review.verdict + ', confidence ' + fixed(outcome.review.confidence) + '. ' + line(outcome.review.explanation))
  })
  const missing = unreviewed(run)
  if (missing.length > 0) lines.push('', ...missing)
  return lines.join('\n')
}

/** Most findings the person's summary lists; the model's report has them all. */
export const SUMMARY_FINDINGS = 10

/** The person's summary, one transcript line each (the terminal draws one line per log). */
export function summaryLines(run: Run): readonly string[] {
  const outcomes = run.outcomes()
  const merged = merge(outcomes, run.minPriority)
  const lines = [
    'Priority review: ' + verdictText(merged, outcomes) + ' · ' + countsText(merged, run.minPriority),
    'Reviewed ' + run.change.range + ': ' + totals(run.change) + ', ' + outcomes.length + (outcomes.length === 1 ? ' reviewer' : ' reviewers'),
    ...merged.findings.slice(0, SUMMARY_FINDINGS).map((finding) => '[' + finding.priority + '] ' + finding.title + ' · ' + anchor(finding)),
  ]
  if (merged.findings.length > SUMMARY_FINDINGS) lines.push('… and ' + (merged.findings.length - SUMMARY_FINDINGS) + ' more findings')
  outcomes.forEach((outcome, index) => {
    if (outcome.review === null) lines.push('Reviewer ' + (index + 1) + '/' + outcomes.length + ' sent no review, as ' + outcome.reason + ': ' + (run.shares[index] ?? []).map((file) => file.path).join(', ') + ' not reviewed')
  })
  lines.push(...unreviewed(run), 'Claude reads the full report with your next message.')
  return lines
}

/** The toast when a review finishes. */
export function headline(run: Run): string {
  const outcomes = run.outcomes()
  const merged = merge(outcomes, run.minPriority)
  return 'Priority review done: ' + verdictText(merged, outcomes) + ' · ' + countsText(merged, run.minPriority)
}

// What the command says.

/** The command's answer once its reviewers are spawned. */
export function startedText(run: Run, model: string): string {
  const started = run.startedCount()
  const head = 'Priority review started on ' + run.change.range + ': ' + totals(run.change) + ', ' + started + (started === 1 ? ' reviewer' : ' reviewers') + ' on ' + (model === 'inherit' ? "this session's model" : model) + '.'
  const refused = run.notStarted().map(({ index, reason }) => 'reviewer ' + (index + 1) + ': ' + reason)
  const tail = ' The report shows here when the last reviewer finishes.'
  return refused.length === 0 ? head + tail : head + ' ' + refused.length + ' of ' + run.shares.length + ' did not start (' + refused.join('; ') + ').' + tail
}

/** The command's answer when the diff holds nothing a reviewer reads. */
export function nothingText(change: Change): string {
  const { excluded } = change.snapshot
  const parts = ['Nothing to review in ' + change.range + '.']
  if (excluded.length > 0) parts.push('Every changed file is excluded: ' + excluded.map((file) => file.path + ' (' + file.reason + ')').join(', ') + '.')
  if (change.untracked !== null && change.untracked > 0) parts.push(change.untracked + (change.untracked === 1 ? ' untracked file is' : ' untracked files are') + ' not in the diff; git add -N includes them.')
  return parts.join(' ')
}

/** The command's answer while an earlier review still runs. */
export function waitingText(run: Run): string {
  const working = run.running().length
  return 'A priority review is still running: ' + working + ' of ' + run.shares.length + (run.shares.length === 1 ? ' reviewer is' : ' reviewers are') + ' working. Its report shows here when they finish.'
}

/** review_submit's answer to a review it took. */
export function receivedText(review: Review): string {
  const count = review.findings.length
  return 'Review received: ' + count + (count === 1 ? ' finding' : ' findings') + ', verdict ' + review.verdict + '. Stop now.'
}

// The command's argument.

const BaseInput = v.pipe(
  v.string(),
  v.trim(),
  v.maxLength(256, 'the base must be at most 256 characters'),
  v.check((text) => !/\s/.test(text), '/prio-review takes one argument: the base to compare with, such as main or HEAD~3'),
  v.check((text) => !text.startsWith('-'), 'the base must name a branch, tag or commit, not an option'),
  v.check((text) => !/[\p{Cc}\p{Cf}]/u.test(text), 'the base must not hold control characters'),
)

export type Args = { readonly kind: 'base'; readonly base: string | null } | { readonly kind: 'refused'; readonly reason: string }

/** /prio-review's argument as typed: nothing (uncommitted changes) or one base revision. */
export function readArgs(args: string): Args {
  const parsed = v.safeParse(BaseInput, args)
  if (!parsed.success) return { kind: 'refused', reason: parsed.issues[0].message }
  return { kind: 'base', base: parsed.output === '' ? null : parsed.output }
}
