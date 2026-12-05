import type { AgentInfo, On, ProcessRunResult } from 'claude-code'
import { expect, mock, test, type Engine } from 'claude-code/testing'
import { parse } from '../hooks/core/config'
import { Outbound } from '../hooks/core/outbound'
import { review as runReview, reviewerEnded, submitReview, type Host, type Reviews } from '../hooks/features/priority-review'
import {
  MASKED_REVIEWER_PROMPT,
  REVIEWER_PROMPT,
  SUBMIT_DESCRIPTION,
  SUBMIT_SCHEMA,
  decodePath,
  merge,
  parseDiff,
  PRIORITIES,
  readArgs,
  readSubmission,
  reportText,
  reviewerCount,
  Run,
  SHARE_LIMIT,
  shareFiles,
  summaryLines,
  task,
  type Change,
  type DiffFile,
  type Finding,
  type Outcome,
  type Priority,
  type Review,
} from '../hooks/features/priority-review.lib'

// Pure logic: the diff, the shares, the reviewer's task, a submission, the run, the merge and the report.

/** mulberry32: a seeded generator, so a failing case can be run again. */
function generator(seed: number): () => number {
  let state = seed >>> 0
  return () => {
    state = (state + 0x6d2b79f5) >>> 0
    let t = state
    t = Math.imul(t ^ (t >>> 15), t | 1)
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61)
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296
  }
}

const pick = <T>(rand: () => number, items: readonly T[]): T => {
  const item = items[Math.floor(rand() * items.length)]
  if (item === undefined) throw new Error('empty list')
  return item
}

// git diff HEAD of a real repository, run with the flags /prio-review passes (core.quotePath=false,
// --find-renames, --src-prefix=a/, --dst-prefix=b/): a spaced name, a quoted name, a lock file, a
// change, a new file, a deletion and a rename with a change.
const FIXTURE =
  [
    'diff --git a/docs/my file.md b/docs/my file.md',
    'index bd4269f..248baca 100644',
    '--- a/docs/my file.md\t',
    '+++ b/docs/my file.md\t',
    '@@ -1 +1 @@',
    '-spaced',
    '+spaced two',
    'diff --git "a/docs/quo\\"te.md" "b/docs/quo\\"te.md"',
    'index bca70f3..d169a2f 100644',
    '--- "a/docs/quo\\"te.md"',
    '+++ "b/docs/quo\\"te.md"',
    '@@ -1 +1 @@',
    '-q',
    '+q2',
    'diff --git a/package-lock.json b/package-lock.json',
    'index 0967ef4..0187f3b 100644',
    '--- a/package-lock.json',
    '+++ b/package-lock.json',
    '@@ -1 +1 @@',
    '-{}',
    '+{"a":1}',
    'diff --git a/src/a.ts b/src/a.ts',
    'index b3c5a95..33a6a6a 100644',
    '--- a/src/a.ts',
    '+++ b/src/a.ts',
    '@@ -1,5 +1,6 @@',
    ' line1',
    '-line2',
    '+line2 changed',
    ' line3',
    ' line4',
    ' line5',
    '+line6',
    'diff --git a/src/fresh.ts b/src/fresh.ts',
    'new file mode 100644',
    'index 0000000..d5a09df',
    '--- /dev/null',
    '+++ b/src/fresh.ts',
    '@@ -0,0 +1 @@',
    '+brand new',
    'diff --git a/src/gone.ts b/src/gone.ts',
    'deleted file mode 100644',
    'index 0d30f1c..0000000',
    '--- a/src/gone.ts',
    '+++ /dev/null',
    '@@ -1 +0,0 @@',
    '-old file',
    'diff --git a/src/old-name.ts b/src/new-name.ts',
    'similarity index 75%',
    'rename from src/old-name.ts',
    'rename to src/new-name.ts',
    'index 2063a38..8ef035d 100644',
    '--- a/src/old-name.ts',
    '+++ b/src/new-name.ts',
    '@@ -1,3 +1,4 @@',
    ' keep1',
    ' keep2',
    ' keep3',
    '+added',
  ].join('\n') + '\n'

/** A modified file's section: \`added\` lines between two context lines, at line \`at\`. */
function fileDiff(path: string, added: number, at = 1): string {
  const lines = Array.from({ length: added }, (_, n) => '+const value' + n + ' = ' + n)
  return ['diff --git a/' + path + ' b/' + path, 'index 1111111..2222222 100644', '--- a/' + path, '+++ b/' + path, '@@ -' + at + ',2 +' + at + ',' + (2 + added) + ' @@', ' first', ...lines, ' last'].join('\n')
}

const file = (path: string, added: number): DiffFile => {
  const parsed = parseDiff(fileDiff(path, added)).files[0]
  if (parsed === undefined) throw new Error('no file parsed')
  return parsed
}

const changeOf = (patch: string, untracked: number | null = 0): Change => ({ root: '/work/repo', range: 'uncommitted changes (against HEAD 0123456789ab)', snapshot: parseDiff(patch), untracked })

test('parseDiff reads each section: paths with spaces, quotes, renames, new and deleted files, counts and hunks; lock files go to excluded', () => {
  const { files, excluded } = parseDiff(FIXTURE)
  expect(files.map((each) => [each.path, each.added, each.removed])).toEqual([
    ['docs/my file.md', 1, 1],
    ['docs/quo"te.md', 1, 1],
    ['src/a.ts', 2, 1],
    ['src/fresh.ts', 1, 0],
    ['src/gone.ts', 0, 1],
    ['src/new-name.ts', 1, 0],
  ])
  expect(excluded).toEqual([{ path: 'package-lock.json', reason: 'lock file', added: 1, removed: 1 }])
  expect(files[2]?.hunks).toEqual([{ oldStart: 1, oldLines: 5, newStart: 1, newLines: 6 }])
  expect(files[3]?.hunks).toEqual([{ oldStart: 0, oldLines: 0, newStart: 1, newLines: 1 }])
  expect(files[4]?.hunks).toEqual([{ oldStart: 1, oldLines: 1, newStart: 0, newLines: 0 }])
  // Each section is kept whole, so a reviewer's task holds it as git wrote it.
  expect(files.map((each) => each.diff).join('\n') + '\n').toBe(FIXTURE.replace(/diff --git a\/package-lock.json[\s\S]*?(?=diff --git a\/src\/a.ts)/, ''))
  expect(parseDiff('')).toEqual({ files: [], excluded: [] })
})

test('decodePath reads a C-quoted path, octal UTF-8 bytes included, and leaves any other token as it is', () => {
  expect(decodePath('"a/caf\\303\\251 \\"x\\".md"')).toBe('a/café "x".md')
  expect(decodePath('"tab\\there\\\\"')).toBe('tab\there\\')
  expect(decodePath('plain/path.ts')).toBe('plain/path.ts')
  const { files } = parseDiff('diff --git "a/caf\\303\\251.md" "b/caf\\303\\251.md"\n--- "a/caf\\303\\251.md"\n+++ "b/caf\\303\\251.md"\n@@ -1 +1 @@\n-a\n+b\n')
  expect(files.map((each) => each.path)).toEqual(['café.md'])
})

test("reviewerCount follows omp's table by changed lines and files, then the max reviewers setting", () => {
  const many = (count: number, each: number): readonly DiffFile[] => Array.from({ length: count }, (_, n) => file('f' + n + '.ts', each))
  const cases: readonly (readonly [readonly DiffFile[], number, number])[] = [
    [many(1, 5000), 16, 1], // one file
    [many(2, 5000), 16, 1], // two files
    [many(10, 9), 16, 1], // 90 lines
    [many(10, 10), 16, 2], // 100 lines
    [many(10, 49), 16, 2], // 490 lines
    [many(10, 50), 16, 4], // 500 lines: ceil(10 / 3)
    [many(3, 200), 16, 1], // 600 lines: ceil(3 / 3)
    [many(10, 200), 16, 5], // 2000 lines: ceil(10 / 2)
    [many(20, 200), 16, 8], // 4000 lines
    [many(30, 200), 16, 16], // 6000 lines
    [many(10, 600), 16, 10], // 6000 lines in 10 files
    [many(30, 200), 3, 3], // the setting caps it
  ]
  for (const [files, max, expected] of cases) expect(reviewerCount(files, max)).toBe(expected)
})

test('property: shareFiles puts every file in exactly one non-empty share, in path order, with as many shares as asked and files allow (seeded)', () => {
  const seed = 0x9e7e
  const rand = generator(seed)
  for (let round = 0; round < 300; round += 1) {
    const where = 'seed ' + seed + ' round ' + round
    const count = 1 + Math.floor(rand() * 40)
    const paths = [...new Set(Array.from({ length: count }, () => pick(rand, ['src', 'lib', 'test', 'docs']) + '/' + Math.floor(rand() * 1000) + '.ts'))]
    const files: readonly DiffFile[] = paths.map((path) => ({ path, diff: '', added: Math.floor(rand() * 300), removed: Math.floor(rand() * 30), hunks: [] }))
    const asked = 1 + Math.floor(rand() * 16)
    const shares = shareFiles(files, asked)
    expect(shares.length, where).toBe(Math.min(asked, files.length))
    for (const share of shares) expect(share.length > 0, where).toBe(true)
    const flat = shares.flat().map((each) => each.path)
    expect(flat, where).toEqual([...paths].sort())
  }
})

test('task gives a reviewer its files, the diff of its share, the other files and the priority floor; a share past SHARE_LIMIT shows hunk headers', () => {
  const patch = [fileDiff('src/a.ts', 3), fileDiff('src/b.ts', 2, 40), fileDiff('test/c.ts', 1)].join('\n') + '\n'
  const change = changeOf(patch)
  const shares = [[...change.snapshot.files.slice(0, 2)], [...change.snapshot.files.slice(2)]]
  const first = task(change, shares, 0)
  expect(first.cut).toEqual([])
  expect(first.prompt).toContain('Review share 1 of 2 of a code change, for /prio-review.')
  expect(first.prompt).toContain('Repository: /work/repo. Paths below are relative to it; Read a file as /work/repo/<path>.')
  expect(first.prompt).toContain('\n- src/a.ts (+3 −0)\n- src/b.ts (+2 −0)\n')
  expect(first.prompt).toContain('Other reviewers have the other 1 changed files: test/c.ts.')
  expect(first.prompt).toContain('<diff>\n' + fileDiff('src/a.ts', 3) + '\n' + fileDiff('src/b.ts', 2, 40) + '\n</diff>')
  expect(first.prompt).not.toContain('test/c.ts (+')
  // Reviewers report every priority; the merge applies the floor.
  expect(first.prompt).not.toContain('Report only')

  const big = changeOf(fileDiff('src/big.ts', 6000) + '\n' + fileDiff('src/small.ts', 1) + '\n')
  const cut = task(big, [big.snapshot.files], 0)
  expect(cut.cut).toEqual(['src/big.ts'])
  expect(cut.prompt).toContain('diff of src/big.ts (+6000 −0) left out, as it is too long; its hunks:\n@@ -1,2 +1,6002 @@')
  expect(cut.prompt).toContain(fileDiff('src/small.ts', 1))
  expect(cut.prompt.length < SHARE_LIMIT + 2000).toBe(true)
})

// Submissions.

const SCOPE_PATCH = [fileDiff('src/a.ts', 3, 10), fileDiff('src/b.ts', 2)].join('\n') + '\n'
const scopeRun = (): Run => {
  const change = changeOf(SCOPE_PATCH)
  return new Run(change, [change.snapshot.files], new Set(), 'P3')
}

const finding = (overrides: Readonly<Record<string, unknown>> = {}): Readonly<Record<string, unknown>> => ({
  title: 'Handle a null response',
  body: 'When the API answers null, the loop reads .items and throws.',
  priority: 'P1',
  confidence: 0.8,
  file_path: 'src/a.ts',
  line_start: 11,
  line_end: 12,
  ...overrides,
})

const submission = (overrides: Readonly<Record<string, unknown>> = {}): Readonly<Record<string, unknown>> => ({
  overall_correctness: 'incorrect',
  explanation: 'One null dereference.',
  confidence: 0.9,
  findings: [finding()],
  ...overrides,
})

test('readSubmission takes a review that fits, ignoring the call keys beside it, and reads an absolute or ./ path as the diff names it', () => {
  const { scope } = scopeRun()
  const read = readSubmission(
    {
      ...submission({ findings: [finding({ file_path: '/work/repo/src/a.ts' }), finding({ file_path: './src/b.ts', line_start: 1, line_end: 1, priority: 'P3' })] }),
      tool: 'mcp__cc-modpack__review_submit',
      tool_use_id: 'repl_1',
      agentId: 'a1',
    },
    scope,
  )
  expect(read).toEqual({
    kind: 'review',
    review: {
      verdict: 'incorrect',
      explanation: 'One null dereference.',
      confidence: 0.9,
      findings: [
        { title: 'Handle a null response', body: 'When the API answers null, the loop reads .items and throws.', priority: 'P1', confidence: 0.8, path: 'src/a.ts', lineStart: 11, lineEnd: 12 },
        { title: 'Handle a null response', body: 'When the API answers null, the loop reads .items and throws.', priority: 'P3', confidence: 0.8, path: 'src/b.ts', lineStart: 1, lineEnd: 1 },
      ],
    },
  })
})

test('readSubmission strips control and format characters from model-written text and makes a title one line', () => {
  const { scope } = scopeRun()
  const read = readSubmission(submission({ explanation: 'ok\u{7} \u{202e}', findings: [finding({ title: 'Fix\nthe\u{1b}[31m  loop\u{200b}', body: 'line one\r\nline\ttwo\u{0}' })] }), scope)
  if (read.kind !== 'review') throw new Error(read.reason)
  expect(read.review.explanation).toBe('ok')
  expect(read.review.findings[0]?.title).toBe('Fix the[31m loop')
  expect(read.review.findings[0]?.body).toBe('line one\nline two')
})

test('readSubmission refuses a review that does not fit, naming each problem', () => {
  const { scope } = scopeRun()
  const refused = (input: unknown): string => {
    const read = readSubmission(input, scope)
    return read.kind === 'refused' ? read.reason : 'taken'
  }
  expect(refused(null)).toBe('the review must be an object with overall_correctness, explanation, confidence and findings')
  expect(refused({})).toBe('overall_correctness is missing; explanation is missing; confidence is missing; findings is missing')
  expect(refused(submission({ findings: [{ title: 'Fix it' }] }))).toBe(
    'findings[0].body is missing; findings[0].priority is missing; findings[0].confidence is missing; findings[0].file_path is missing; findings[0].line_start is missing; findings[0].line_end is missing',
  )
  expect(refused(submission({ overall_correctness: 'fine', confidence: 2 }))).toBe('overall_correctness: overall_correctness must be "correct" or "incorrect"; confidence: confidence must be a number from 0 to 1')
  expect(refused(submission({ explanation: ' \n ' }))).toBe('explanation: explanation must not be empty')
  expect(refused(submission({ findings: [finding({ priority: 1 })] }))).toBe('findings[0].priority: priority must be P0, P1, P2 or P3')
  expect(refused(submission({ findings: [finding({ title: 'x'.repeat(121) })] }))).toBe('findings[0].title: title must be at most 120 characters')
  expect(refused(submission({ findings: [finding({ line_start: 0 })] }))).toBe('findings[0].line_start: line_start must be a whole number from 1')
  expect(refused(submission({ findings: [finding({ line_start: 12, line_end: 11 })] }))).toBe('findings[0]: line_end must not come before line_start')
  expect(refused(submission({ findings: [finding({ line_start: 10, line_end: 20 })] }))).toBe('findings[0]: a finding covers at most 10 lines')
  expect(refused(submission({ findings: Array.from({ length: 51 }, () => finding()) }))).toBe('findings: findings holds at most 50; keep the most important')
  expect(refused(submission({ overall_correctness: 'correct', findings: [finding({ priority: 'P0' })] }))).toBe('a review with a P0 or P1 finding must say overall_correctness "incorrect"')
  // A second call a model made beside its review, seen live: "incorrect" with nothing to show for it.
  expect(refused(submission({ explanation: 'placeholder', confidence: 0.1, findings: [] }))).toBe('a review that says "incorrect" must list the findings that make it so')
  expect(refused(submission({ findings: [finding({ file_path: 'src/other.ts' })] }))).toBe('findings[0].file_path: "src/other.ts" is not a changed file of this review; use a path from your task')
  // src/a.ts changed lines 10 to 14 (new side) and 10 to 11 (old side); line 30 is outside both.
  expect(refused(submission({ findings: [finding(), finding({ line_start: 30, line_end: 31 })] }))).toBe('findings[1]: lines 30-31 of src/a.ts touch none of its changed hunks; anchor the finding on lines the change touches')
  // A correct review may carry P2 and P3 findings, and an empty list.
  expect(refused(submission({ overall_correctness: 'correct', findings: [finding({ priority: 'P2' })] }))).toBe('taken')
  expect(refused(submission({ overall_correctness: 'correct', findings: [] }))).toBe('taken')
})

// The run.

const review = (verdict: 'correct' | 'incorrect', confidence: number, findings: readonly Finding[] = []): Review => ({ verdict, explanation: 'Because.', confidence, findings })
const found = (priority: Priority, path = 'src/a.ts', confidence = 0.5, lineStart = 11): Finding => ({ title: priority + ' at ' + path + ':' + lineStart, body: 'Body.', priority, confidence, path, lineStart, lineEnd: lineStart })

test('a run moves each reviewer from starting to refused or running, takes one review from a running reviewer, and is done once none starts or runs', () => {
  const change = changeOf([fileDiff('a.ts', 60), fileDiff('b.ts', 60), fileDiff('c.ts', 60)].join('\n') + '\n')
  const [a, b, c] = change.snapshot.files
  if (a === undefined || b === undefined || c === undefined) throw new Error('fixture')
  const run = new Run(change, [[a], [b], [c]], new Set(), 'P3')
  run.started(0, 'r1')
  run.refused(1, 'too many agents')
  expect(run.isDone()).toBe(false)
  // An agent of the type that ends while a spawn has not answered is claimed, and waits for its id.
  expect(run.ended('r3', 'failed')).toBe(true)
  run.started(2, 'r3')
  expect(run.running()).toEqual(['r1'])
  expect(run.take('r9', review('correct', 1))).toBe('not-running')
  expect(run.take('r1', review('incorrect', 0.7, [found('P1')]))).toBe('taken')
  expect(run.take('r1', review('correct', 1))).toBe('again')
  expect(run.ended('r1', 'completed')).toBe(true)
  expect(run.take('r1', review('correct', 1))).toBe('not-running')
  // Ended, refused and unknown ids no longer move the run.
  expect(run.ended('r1', 'completed')).toBe(false)
  expect(run.ended('r7', 'completed')).toBe(false)
  run.started(1, 'late')
  expect(run.isDone()).toBe(true)
  expect(run.startedCount()).toBe(2)
  expect(run.notStarted()).toEqual([{ index: 1, reason: 'too many agents' }])
  expect(run.outcomes()).toEqual([
    { review: review('incorrect', 0.7, [found('P1')]) },
    { review: null, reason: 'it was not started: too many agents' },
    { review: null, reason: 'it failed before calling review_submit' },
  ])
})

test('abandonStarting counts a start that never answered as refused', () => {
  const change = changeOf(fileDiff('a.ts', 1) + '\n')
  const run = new Run(change, [change.snapshot.files], new Set(), 'P3')
  run.abandonStarting('its start did not finish')
  expect(run.isDone()).toBe(true)
  expect(run.outcomes()).toEqual([{ review: null, reason: 'it was not started: its start did not finish' }])
})

// Merging.

test('merge says incorrect when a review does, at the surest such confidence; correct when all do, at the least sure; incomplete when a review is missing', () => {
  const missing: Outcome = { review: null, reason: 'it failed before calling review_submit' }
  expect(merge([{ review: review('correct', 0.9) }, { review: review('correct', 0.6) }], 'P3').verdict).toEqual({ kind: 'correct', confidence: 0.6 })
  expect(merge([{ review: review('incorrect', 0.4) }, { review: review('incorrect', 0.8) }, missing], 'P3').verdict).toEqual({ kind: 'incorrect', confidence: 0.8 })
  expect(merge([{ review: review('correct', 0.9) }, missing], 'P3').verdict).toEqual({ kind: 'incomplete' })
  expect(merge([missing], 'P3').verdict).toEqual({ kind: 'incomplete' })
})

test('merge lists findings at the floor or above, most urgent and surest first, and counts those below', () => {
  const merged = merge([{ review: review('incorrect', 0.9, [found('P3', 'z.ts'), found('P1', 'b.ts', 0.4), found('P0', 'c.ts')]) }, { review: review('incorrect', 0.5, [found('P1', 'a.ts', 0.9), found('P2', 'a.ts')]) }], 'P1')
  expect(merged.findings.map((each) => each.priority + ' ' + each.path)).toEqual(['P0 c.ts', 'P1 a.ts', 'P1 b.ts'])
  expect(merged.counts).toEqual({ P0: 1, P1: 2, P2: 0, P3: 0 })
  expect(merged.dropped).toBe(2)
})

test('property: merge does not depend on the order of the reviews; another incorrect review never makes it correct; the floor keeps only findings at or above it (seeded)', () => {
  const seed = 0x51de
  const rand = generator(seed)
  for (let round = 0; round < 300; round += 1) {
    const where = 'seed ' + seed + ' round ' + round
    const outcomes: Outcome[] = Array.from({ length: 1 + Math.floor(rand() * 6) }, () => {
      if (rand() < 0.15) return { review: null, reason: 'it ended without calling review_submit' }
      const findings = Array.from({ length: Math.floor(rand() * 4) }, () => found(pick(rand, PRIORITIES), pick(rand, ['a.ts', 'b.ts']), Math.round(rand() * 10) / 10, 1 + Math.floor(rand() * 5)))
      return { review: review(rand() < 0.5 ? 'correct' : 'incorrect', Math.round(rand() * 100) / 100, findings) }
    })
    const floor = pick(rand, PRIORITIES)
    const merged = merge(outcomes, floor)
    const shuffled = [...outcomes].sort(() => rand() - 0.5)
    expect(merge(shuffled, floor), where).toEqual(merged)
    expect(merge([...outcomes, { review: review('incorrect', 0.5) }], floor).verdict.kind, where).toBe('incorrect')
    const all = outcomes.flatMap((outcome) => (outcome.review === null ? [] : outcome.review.findings))
    expect(merged.findings.length + merged.dropped, where).toBe(all.length)
    for (const each of merged.findings) expect(PRIORITIES.indexOf(each.priority) <= PRIORITIES.indexOf(floor), where).toBe(true)
  }
})

// The report.

test('the report gives the model the verdict, the counts, every finding with its body, each reviewer and what was not reviewed; the summary gives the person one line each', () => {
  const patch = [fileDiff('src/a.ts', 60, 10), fileDiff('src/b.ts', 60), fileDiff('package-lock.json', 1)].join('\n') + '\n'
  const change = changeOf(patch, 2)
  const [a, b] = change.snapshot.files
  if (a === undefined || b === undefined) throw new Error('fixture')
  const run = new Run(change, [[a], [b]], new Set(['src/b.ts']), 'P1')
  run.started(0, 'r1')
  run.started(1, 'r2')
  run.take('r1', review('incorrect', 0.9, [found('P0', 'src/a.ts', 0.95, 12), found('P3', 'src/a.ts')]))
  run.ended('r1', 'completed')
  run.ended('r2', 'stopped')
  expect(reportText(run)).toBe(
    [
      'Priority review of uncommitted changes (against HEAD 0123456789ab) in /work/repo: 2 files, +120 −0, 2 reviewers.',
      'Verdict: incorrect, confidence 0.90.',
      'Findings: P0 1 · P1 0 (1 below P1 not listed).',
      '',
      '1. [P0] P0 at src/a.ts:12',
      '   src/a.ts:12 · confidence 0.95',
      '   Body.',
      '',
      'Reviewers:',
      '- 1/2 (src/a.ts): incorrect, confidence 0.90. Because.',
      '- 2/2 (src/b.ts): no review, as it stopped before calling review_submit. Its files were not reviewed.',
      '',
      'Not reviewed: package-lock.json (lock file).',
      'Not reviewed: 2 untracked files, which are not in the diff (git add -N includes them).',
      'Shown in part: src/b.ts; the diff was too long, so its reviewer had the hunk headers and the file.',
    ].join('\n'),
  )
  expect(summaryLines(run)).toEqual([
    'Priority review: incorrect, confidence 0.90 · P0 1 · P1 0 (1 below P1 not listed)',
    'Reviewed uncommitted changes (against HEAD 0123456789ab): 2 files, +120 −0, 2 reviewers',
    '[P0] P0 at src/a.ts:12 · src/a.ts:12',
    'Reviewer 2/2 sent no review, as it stopped before calling review_submit: src/b.ts not reviewed',
    'Not reviewed: package-lock.json (lock file).',
    'Not reviewed: 2 untracked files, which are not in the diff (git add -N includes them).',
    'Shown in part: src/b.ts; the diff was too long, so its reviewer had the hunk headers and the file.',
    'Claude reads the full report with your next message.',
  ])
})

test('readArgs takes nothing or one base, and refuses an option, a second word or a control character', () => {
  expect(readArgs('')).toEqual({ kind: 'base', base: null })
  expect(readArgs('  main ')).toEqual({ kind: 'base', base: 'main' })
  expect(readArgs('origin/main~3')).toEqual({ kind: 'base', base: 'origin/main~3' })
  expect(readArgs('main extra')).toEqual({ kind: 'refused', reason: '/prio-review takes one argument: the base to compare with, such as main or HEAD~3' })
  expect(readArgs('--output=/tmp/x')).toEqual({ kind: 'refused', reason: 'the base must name a branch, tag or commit, not an option' })
  expect(readArgs('main\u{7}')).toEqual({ kind: 'refused', reason: 'the base must not hold control characters' })
  expect(readArgs('x'.repeat(257))).toEqual({ kind: 'refused', reason: 'the base must be at most 256 characters' })
})

// Wiring. The kit tests what it can reach: registration, the offers, the
// refusals before any spawn, and the spawns themselves. A spawn the kit
// answers carries no agent id ("set by core"), so what follows a spawn runs
// against a fake host through the functions the hooks call.

const TOOL = 'mcp__cc-modpack__review_submit'
const TYPE = 'cc-modpack:reviewer'
const PROVIDER = { plugin: 'cc-modpack@inline', tier: 'user' } as const
const ON = { priority_review: true } as const
const HEAD = 'abcdef0123456789abcdef0123456789abcdef01'
const MERGE_BASE = '5555555555555555555555555555555555555555'
const AWS = 'AKIAIOSFODNN7EXAMPLE'

// Three files of 50 added lines: 150 lines, so two reviewers; src/a.ts holds a key, which the outbound gate redacts.
const PATCH = [fileDiff('src/a.ts', 50, 10).replace('+const value7 = 7', '+const key = "' + AWS + '"'), fileDiff('src/b.ts', 50), fileDiff('test/c.ts', 50), fileDiff('yarn.lock', 3)].join('\n') + '\n'

type GitAnswer = { readonly exitCode: number; readonly stdout: string; readonly stderr?: string; readonly truncated?: true }
type Repo = { readonly top?: GitAnswer; readonly head?: GitAnswer; readonly named?: GitAnswer; readonly mergeBase?: GitAnswer; readonly diff: GitAnswer; readonly untracked?: GitAnswer }

const ok = (stdout: string): GitAnswer => ({ exitCode: 0, stdout })
const fails = (stderr: string): GitAnswer => ({ exitCode: 128, stdout: '', stderr })

/** What git answers each command /prio-review runs. */
function gitAnswer(repo: Repo, argv: readonly string[]): ProcessRunResult {
  const args = argv.slice(1)
  const answer: GitAnswer | undefined = args.includes('--show-toplevel')
    ? (repo.top ?? ok('/work/repo\n'))
    : args.includes('HEAD^{commit}')
      ? (repo.head ?? ok(HEAD + '\n'))
      : args.includes('--end-of-options')
        ? (repo.named ?? ok('9999999999999999999999999999999999999999\n'))
        : args[0] === 'merge-base'
          ? (repo.mergeBase ?? ok(MERGE_BASE + '\n'))
          : args.includes('diff')
            ? repo.diff
            : args[0] === 'ls-files'
              ? (repo.untracked ?? ok(''))
              : undefined
  if (answer === undefined) throw new Error('unexpected command: ' + argv.join(' '))
  return { exitCode: answer.exitCode, stdout: answer.stdout, stderr: answer.stderr ?? '', isStdoutTruncated: answer.truncated === true, isStderrTruncated: false }
}

type Fake = {
  readonly host: Host
  readonly ran: string[]
  readonly spawned: { readonly prompt: string; readonly description: string | undefined; readonly subagentType: string | undefined }[]
  readonly logs: string[]
  readonly toasts: string[]
  readonly appended: string[]
  listed: AgentInfo[]
}

/** A host whose spawns start agent-1, agent-2, ..., unless \`deny\` refuses that one. */
function fake(repo: Repo, deny: (index: number) => string | null = () => null, appendDeny: string | null = null): Fake {
  const made: Fake = {
    ran: [],
    spawned: [],
    logs: [],
    toasts: [],
    appended: [],
    listed: [],
    host: {
      process: {
        run: async (argv) => {
          made.ran.push(argv.join(' '))
          return gitAnswer(repo, argv)
        },
      },
      session: {
        cwd: async () => '/work/repo/src',
        append: async (args) => {
          made.appended.push(args.message.content.map((block) => ('text' in block && typeof block['text'] === 'string' ? block['text'] : '')).join(''))
          return appendDeny === null ? { message: { type: 'user', role: 'user', content: args.message.content }, uuid: 'row-1' } : { deny: appendDeny }
        },
      },
      agent: {
        spawn: async (input) => {
          made.spawned.push({ prompt: input.prompt, description: input.description, subagentType: input.subagentType })
          const refusal = deny(made.spawned.length)
          return refusal === null ? { model: 'claude-test', agentId: 'agent-' + made.spawned.length } : { deny: refusal }
        },
        list: async () => made.listed,
      },
      ui: {
        log: (text) => {
          made.logs.push(text)
        },
        toast: (text) => {
          if (text !== undefined) made.toasts.push(text)
        },
      },
    },
  }
  return made
}

function reviewsFor(options: Readonly<Record<string, unknown>> = {}, outbound = new Outbound({})): Reviews & { readonly notes: string[] } {
  const { config } = parse({ ...ON, ...options })
  if (!config.priority_review.enabled) throw new Error('Priority review is off')
  const notes: string[] = []
  return { settings: config.priority_review, outbound, fellBack: (note) => notes.push(note), run: null, notes }
}

const prioText = async (fakeHost: Fake, reviews: Reviews, args = ''): Promise<string> => (await runReview(fakeHost.host, reviews, args)).text ?? ''

// Through the kit.

function floor(on: On, rename: (name: string) => string = (name) => name): { readonly agents: Readonly<Record<string, unknown>>[]; readonly tools: Readonly<Record<string, unknown>>[]; readonly commands: Readonly<Record<string, unknown>>[] } {
  const registered = { agents: [] as Readonly<Record<string, unknown>>[], tools: [] as Readonly<Record<string, unknown>>[], commands: [] as Readonly<Record<string, unknown>>[] }
  on('session.start', ($$, e) => ({ cwd: e.cwd }))
  on('command.register', ($$, e) => {
    registered.commands.push(e)
    return { value: { command: e.name } }
  })
  on('tool.register', ($$, e) => {
    registered.tools.push(e)
    return { value: { tool: 'mcp__cc-modpack__' + rename(e.name) } }
  })
  on('agent.register', ($$, e) => {
    registered.agents.push(e)
    return { value: { agent: 'cc-modpack:' + rename(e.name) } }
  })
  on('settings.read', () => ({ value: {} }))
  mock.env(on, {})
  return registered
}

function kitRepo(on: On, repo: Repo): { readonly spawned: string[] } {
  const spawned: string[] = []
  on('session.cwd', () => ({ value: '/work/repo/src' }))
  on('process.run', ($$, e) => ({ value: gitAnswer(repo, e.argv) }))
  on('agent.spawn', ($$, e) => {
    spawned.push(e.prompt)
    return { model: 'claude-test', agentId: 'dropped-by-the-kit' }
  })
  // A report no hook takes goes to the parent as written.
  on('agent.report', ($$, e) => ({ text: e.text }))
  return { spawned }
}

const start = ($: Engine) => $.session.start({ cwd: '/work/repo', surface: null, isInteractive: false })
const command = ($: Engine, name: string, args = '') => $.command.run({ command: name, args, origin: { kind: 'composer' }, presentation: { isFullscreen: false, columns: 200 } })
const modpack = async ($: Engine): Promise<string> => (await command($, 'modpack')).text ?? ''

test('off: nothing is registered, and no hook serves the command, the tool or a report', async ($, on) => {
  const registered = floor(on)
  on('command.run', ($$, e) => ({ text: 'unserved ' + e.command }))
  on('tool.run', () => ({ result: 'unserved' }))
  on('agent.report', ($$, e) => ({ text: e.text }))
  await start($)
  expect(registered.agents).toEqual([])
  expect(registered.tools).toEqual([])
  expect(registered.commands.map((each) => each['name'])).toEqual(['modpack'])
  expect((await command($, 'prio-review')).text).toBe('unserved prio-review')
  expect(await $.tool.call({ tool: TOOL, agentId: 'agent-1', ...submission() })).toEqual({ result: 'unserved' })
  expect(await $.agent.report({ agentId: 'agent-1', subagentType: TYPE, provider: PROVIDER, status: 'completed', text: 'done' })).toEqual({ text: 'done' })
})

test('on: session start registers the reviewer type on the reviewer model, review_submit with its schema in the prompt, and /prio-review', { options: { ...ON, priority_review_reviewer_model: 'haiku' } }, async ($, on) => {
  const registered = floor(on)
  await start($)
  expect(registered.agents).toEqual([
    {
      name: 'reviewer',
      description: 'Reviews one share of a code change for /prio-review and submits findings ranked P0 to P3 with review_submit. Only /prio-review starts it.',
      prompt: REVIEWER_PROMPT,
      tools: ['Read', 'Grep', 'Glob', TOOL],
      model: 'haiku',
    },
  ])
  expect(registered.tools).toEqual([{ name: 'review_submit', description: SUBMIT_DESCRIPTION, inputSchema: SUBMIT_SCHEMA, isDeferred: false, isReadOnly: true }])
  expect(registered.commands.find((each) => each['name'] === 'prio-review')).toEqual({
    name: 'prio-review',
    description: 'Review the change with read-only reviewers that rank findings P0 to P3. Name a base to review the change since it; leave it out for uncommitted changes.',
    argumentHint: '[base]',
  })
  expect(await modpack($)).toMatch(/\n {2}Priority review +on\n/)
})

test('with Secret masking on, the reviewer prompt explains the $CCMP_ names its diff and its reads show', { options: { ...ON, secret_masking: true } }, async ($, on) => {
  const registered = floor(on)
  await start($)
  expect(registered.agents.map((agent) => agent['prompt'])).toEqual([MASKED_REVIEWER_PROMPT])
  expect(MASKED_REVIEWER_PROMPT.startsWith(REVIEWER_PROMPT + '\n\n<secret-names>\nA name of the form $CCMP_<KIND>_<n> or $CCMP_<n>')).toBe(true)
})

test('a reviewer type registered under another name stops the feature, with the reason in /modpack', { options: ON }, async ($, on) => {
  floor(on, (name) => 'other-' + name)
  await start($)
  expect(await modpack($)).toContain('the reviewer type registered as cc-modpack:other-reviewer, not cc-modpack:reviewer, so /prio-review could not start it')
})

test('review_submit is offered to a reviewer alone, and the reviewer type to no model', { options: ON }, async ($, on) => {
  on('tool.offer', () => ({ isOffered: true }))
  on('agent.offer', () => ({ isOffered: true }))
  expect(await $.tool.offer({ tool: TOOL, provider: PROVIDER, for: 'list' })).toEqual({ isOffered: false })
  expect(await $.tool.offer({ tool: TOOL, provider: PROVIDER, for: 'call', agentId: 'x', subagentType: 'Explore' })).toEqual({ isOffered: false })
  expect(await $.tool.offer({ tool: TOOL, provider: PROVIDER, for: 'list', agentId: 'agent-1', subagentType: TYPE })).toEqual({ isOffered: true })
  expect(await $.agent.offer({ agent: TYPE, description: 'Reviews.', source: 'plugin', provider: PROVIDER })).toEqual({ isOffered: false })
})

test('with no review running, review_submit refuses every caller and a reviewer report goes on to its parent', { options: ON }, async ($, on) => {
  on('agent.report', ($$, e) => ({ text: e.text }))
  expect(await $.tool.call({ tool: TOOL, ...submission() })).toMatchObject({ isError: true, text: 'review_submit takes reviews only from the reviewers of a running /prio-review.' })
  expect(await $.tool.call({ tool: TOOL, agentId: 'agent-1', ...submission() })).toMatchObject({ isError: true })
  expect(await $.agent.report({ agentId: 'agent-1', subagentType: TYPE, provider: PROVIDER, status: 'completed', text: 'done' })).toEqual({ text: 'done' })
})

test('/prio-review spawns each reviewer as the reviewer type with its redacted task; the kit names no agent, so the review stops there', { options: ON }, async ($, on) => {
  const { spawned } = kitRepo(on, { diff: ok(PATCH) })
  expect((await command($, 'prio-review')).text).toBe('Priority review did not start: no reviewer could start (the engine named no agent).')
  expect(spawned.length).toBe(2)
  expect(spawned[0]).toContain('+const key = "⟦SECRET:AWS_ACCESS_KEY:REDACTED⟧"')
  expect(spawned.join('')).not.toContain(AWS)
})

for (const [what, repo, args, text] of [
  ['outside a repository', { top: fails('fatal: not a git repository'), diff: ok('') }, '', 'Priority review did not start: this folder is not in a git repository (fatal: not a git repository).'],
  ['before the first commit', { head: fails(''), diff: ok('') }, '', 'Priority review did not start: the repository has no commit yet.'],
  ['with a base that names no commit', { named: fails(''), diff: ok('') }, 'nope', 'Priority review did not start: "nope" names no commit here.'],
  ['with a base that shares no history', { mergeBase: fails(''), diff: ok('') }, 'orphan', 'Priority review did not start: orphan and HEAD share no history.'],
  ['with a diff over 4 MiB', { diff: { exitCode: 0, stdout: PATCH, truncated: true } }, '', 'Priority review did not start: git diff failed: its output is over 4 MiB.'],
  ['with nothing changed', { diff: ok('') }, '', 'Nothing to review in uncommitted changes (against HEAD abcdef012345).'],
  [
    'with only excluded files changed',
    { diff: ok(fileDiff('yarn.lock', 2) + '\n'), untracked: ok('a\0') },
    '',
    'Nothing to review in uncommitted changes (against HEAD abcdef012345). Every changed file is excluded: yarn.lock (lock file). 1 untracked file is not in the diff; git add -N includes them.',
  ],
  ['with two arguments', { diff: ok('') }, 'main dev', '/prio-review takes one argument: the base to compare with, such as main or HEAD~3'],
] as const) {
  test('/prio-review says why it does not start ' + what + ', and spawns nothing', { options: ON }, async ($, on) => {
    const { spawned } = kitRepo(on, repo)
    expect((await command($, 'prio-review', args)).text).toBe(text)
    expect(spawned).toEqual([])
  })
}

// After the spawns, against a fake host.

test('a review runs from the git commands to one merged report: two reviewers, their reviews checked, their reports consumed', async () => {
  const host = fake({ diff: ok(PATCH), untracked: ok('notes.txt\0scratch.md\0') })
  const reviews = reviewsFor({ priority_review_min_priority: 'P2' })
  expect(await prioText(host, reviews, 'main')).toBe(
    'Priority review started on the change since main (merge base 555555555555, up to the working tree): 3 files, +150 −0, 2 reviewers on ' +
      "this session's model. The report shows here when the last reviewer finishes.",
  )
  expect(host.ran).toEqual([
    'git rev-parse --show-toplevel',
    'git rev-parse --verify --quiet HEAD^{commit}',
    'git rev-parse --verify --quiet --end-of-options main^{commit}',
    'git merge-base 9999999999999999999999999999999999999999 ' + HEAD,
    'git -c core.quotePath=false diff --no-color --no-ext-diff --no-textconv --no-relative --find-renames --src-prefix=a/ --dst-prefix=b/ ' + MERGE_BASE,
    'git ls-files --others --exclude-standard -z',
  ])
  expect(host.spawned.map((each) => [each.subagentType, each.description])).toEqual([
    [TYPE, 'Priority review 1/2'],
    [TYPE, 'Priority review 2/2'],
  ])
  const [first, second] = host.spawned
  expect(first?.prompt).toContain('- src/a.ts (+50 −0)\n- src/b.ts (+50 −0)\n')
  expect(first?.prompt).toContain('+const key = "⟦SECRET:AWS_ACCESS_KEY:REDACTED⟧"')
  expect(second?.prompt).toContain('- test/c.ts (+50 −0)\n')

  // Only a running reviewer may submit, and only a review that fits.
  const stranger = { deny: 'review_submit takes reviews only from the reviewers of a running /prio-review.' }
  expect(submitReview(reviews, { ...submission() })).toEqual(stranger)
  expect(submitReview(reviews, { ...submission(), agentId: 'agent-9' })).toEqual(stranger)
  // A stranger is told so first, never what its review would need to fit.
  expect(submitReview(reviews, { ...submission({ findings: [finding({ file_path: 'src/zzz.ts' })] }), agentId: 'agent-9' })).toEqual(stranger)
  expect(submitReview(reviews, { ...submission({ findings: [finding({ file_path: 'src/zzz.ts' })] }), agentId: 'agent-1' })).toEqual({
    deny: 'review_submit: findings[0].file_path: "src/zzz.ts" is not a changed file of this review; use a path from your task. Fix these and call review_submit again.',
  })
  const both = [finding(), finding({ title: 'Rename a helper', priority: 'P3', file_path: 'src/b.ts', line_start: 2, line_end: 2 })]
  expect(submitReview(reviews, { ...submission({ findings: both }), agentId: 'agent-1' })).toEqual({ result: 'Review received: 2 findings, verdict incorrect. Stop now.', isEnd: true })
  expect(submitReview(reviews, { ...submission(), agentId: 'agent-1' })).toEqual({ deny: 'Your review is already in. Stop now.' })

  // The first report is claimed, and nothing shows yet; a second /prio-review waits.
  expect(await reviewerEnded(host.host, reviews, 'agent-1', 'completed')).toBe(true)
  expect(host.logs).toEqual([])
  host.listed = [agentInfo('agent-2', 'running')]
  expect(await prioText(host, reviews)).toBe('A priority review is still running: 1 of 2 reviewers are working. Its report shows here when they finish.')
  submitReview(reviews, { ...submission({ overall_correctness: 'correct', confidence: 0.7, findings: [] }), agentId: 'agent-2' })
  expect(await reviewerEnded(host.host, reviews, 'agent-2', 'completed')).toBe(true)

  expect(host.logs).toEqual([
    'Priority review: incorrect, confidence 0.90 · P0 0 · P1 1 · P2 0 (1 below P2 not listed)',
    'Reviewed the change since main (merge base 555555555555, up to the working tree): 3 files, +150 −0, 2 reviewers',
    '[P1] Handle a null response · src/a.ts:11-12',
    'Not reviewed: yarn.lock (lock file).',
    'Not reviewed: 2 untracked files, which are not in the diff (git add -N includes them).',
    'Claude reads the full report with your next message.',
  ])
  expect(host.toasts).toEqual(['Priority review done: incorrect, confidence 0.90 · P0 0 · P1 1 · P2 0 (1 below P2 not listed)'])
  expect(host.appended.length).toBe(1)
  const [text] = host.appended
  expect(text).toStartWith('/prio-review finished; its report follows. Act on it only when the person asks.\n\nPriority review of the change since main')
  expect(text).toContain('\n1. [P1] Handle a null response\n   src/a.ts:11-12 · confidence 0.80\n   When the API answers null, the loop reads .items and throws.\n')
  expect(text).toContain('\n- 2/2 (test/c.ts): correct, confidence 0.70. One null dereference.')
  expect(reviews.notes).toEqual([])

  // The review is over: a late report is not claimed, and a review is refused.
  expect(reviews.run).toBe(null)
  expect(await reviewerEnded(host.host, reviews, 'agent-1', 'completed')).toBe(false)
  expect(submitReview(reviews, { ...submission(), agentId: 'agent-2' })).toEqual(stranger)
})

function agentInfo(id: string, status: AgentInfo['status']): AgentInfo {
  return { id, description: '', type: TYPE, status, kind: 'local_agent', taskStatus: 'completed', label: '', startTime: 0, cwd: '/work/repo', tokenCount: 0, tokenSamples: [], hasRow: false }
}

test('a reviewer that fails without a review leaves the verdict incomplete, and names its files as not reviewed', async () => {
  const host = fake({ diff: ok(PATCH) })
  const reviews = reviewsFor()
  await prioText(host, reviews)
  submitReview(reviews, { ...submission({ overall_correctness: 'correct', findings: [] }), agentId: 'agent-1' })
  await reviewerEnded(host.host, reviews, 'agent-1', 'completed')
  await reviewerEnded(host.host, reviews, 'agent-2', 'failed')
  expect(host.logs[0]).toBe('Priority review: incomplete: 1 of 2 reviewers sent no review · P0 0 · P1 0 · P2 0 · P3 0')
  expect(host.logs).toContain('Reviewer 2/2 sent no review, as it failed before calling review_submit: test/c.ts not reviewed')
})

test('a reviewer the engine refuses is named, and the review goes on with the others', async () => {
  const host = fake({ diff: ok(PATCH) }, (index) => (index === 2 ? 'too many agents are running' : null))
  const reviews = reviewsFor()
  expect(await prioText(host, reviews)).toBe(
    'Priority review started on uncommitted changes (against HEAD abcdef012345): 3 files, +150 −0, 1 reviewer on ' +
      "this session's model. 1 of 2 did not start (reviewer 2: too many agents are running). The report shows here when the last reviewer finishes.",
  )
  submitReview(reviews, { ...submission(), agentId: 'agent-1' })
  await reviewerEnded(host.host, reviews, 'agent-1', 'completed')
  expect(host.logs).toContain('Reviewer 2/2 sent no review, as it was not started: too many agents are running: test/c.ts not reviewed')
})

test('with every spawn refused, the review does not start and leaves nothing running', async () => {
  const host = fake({ diff: ok(PATCH) }, () => 'agents are off here')
  const reviews = reviewsFor()
  expect(await prioText(host, reviews)).toBe('Priority review did not start: no reviewer could start (agents are off here).')
  expect(reviews.run).toBe(null)
})

test('a review whose report never came is settled from the agent list and delivered, and a new one starts', async () => {
  const host = fake({ diff: ok(PATCH) })
  const reviews = reviewsFor()
  await prioText(host, reviews)
  submitReview(reviews, { ...submission(), agentId: 'agent-2' })
  host.listed = [agentInfo('agent-1', 'running'), agentInfo('agent-2', 'completed')]
  expect(await prioText(host, reviews)).toBe('A priority review is still running: 1 of 2 reviewers are working. Its report shows here when they finish.')
  host.listed = [agentInfo('agent-2', 'completed')]
  expect(await prioText(host, reviews)).toMatch(/^Priority review started on /)
  expect(host.logs[0]).toBe('Priority review: incorrect, confidence 0.90 · P0 0 · P1 1 · P2 0 · P3 0')
  expect(host.logs).toContain('Reviewer 1/2 sent no review, as it stopped before calling review_submit: src/a.ts, src/b.ts not reviewed')
  expect(host.spawned.length).toBe(4)
})

test('the max reviewers setting caps the spawns', async () => {
  const host = fake({ diff: ok(PATCH) })
  expect(await prioText(host, reviewsFor({ priority_review_max_reviewers: 1 }))).toContain(': 3 files, +150 −0, 1 reviewer on ')
  expect(host.spawned.length).toBe(1)
})

test('with the outbound gate closed, no task is sent and the review does not start', async () => {
  const outbound = new Outbound({})
  outbound.maskWith(() => {
    throw new Error('the masker is closed')
  })
  const host = fake({ diff: ok(PATCH) })
  const reviews = reviewsFor({}, outbound)
  expect(await prioText(host, reviews)).toBe('Priority review did not start: the outbound gate is closed, so no diff was sent (the masker is closed). Try again after your next message.')
  expect(host.spawned).toEqual([])
  expect(reviews.run).toBe(null)
})

test('a report the conversation refuses leaves a receipt, after the summary was shown', async () => {
  const host = fake({ diff: ok(fileDiff('src/a.ts', 3, 10) + '\n') }, () => null, 'refused by a test')
  const reviews = reviewsFor()
  await prioText(host, reviews)
  submitReview(reviews, { ...submission(), agentId: 'agent-1' })
  await reviewerEnded(host.host, reviews, 'agent-1', 'completed')
  expect(host.logs.length > 0).toBe(true)
  expect(reviews.notes).toEqual(['the review report did not join the conversation: refused by a test'])
})

test('when reviewers started and none sent a review, the summary and the report name the likely cause', async () => {
  const host = fake({ diff: ok(fileDiff('src/a.ts', 3, 10) + '\n') })
  const reviews = reviewsFor()
  await prioText(host, reviews)
  await reviewerEnded(host.host, reviews, 'agent-1', 'completed')
  const hint = 'No reviewer sent a review. Outside auto mode each review_submit call asks for approval, and claude -p refuses it: use auto mode, approve the calls, or allow mcp__cc-modpack__review_submit.'
  expect(host.logs).toContain(hint)
  expect(host.appended[0]).toContain('\n' + hint)
})
