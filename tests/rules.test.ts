import type { FsEntry, FsStat, On } from 'claude-code'
import { expect, mock, test } from 'claude-code/testing'
import { parse } from '../hooks/core/config'
import { Receipts } from '../hooks/core/receipts'
import { loadRules, MAX_BYTES, MAX_FILES, RuleBook, ruleFolder, rulesFor, watchRules, type Host, type RuleSet } from '../hooks/core/rules'
import {
  applies,
  INTERRUPT_MODES,
  parseRule,
  REPEAT_MODES,
  serializeRule,
  type Parsed,
  type Rule,
  type RuleFields,
  type Target,
} from '../hooks/core/rules.lib'
import { RE2JS } from '../hooks/vendor/re2js/index.js'
import { BUILTIN, OMP_TESTS } from './fixtures/rules/omp'

// --- Helpers.

/** A rule's fields as plain data, or the outcome itself when it is no rule. */
function fieldsOf(parsed: Parsed): unknown {
  if (parsed.kind !== 'rule') return parsed
  const { path: _path, patterns: _patterns, where: _where, pathGlobs: _pathGlobs, agentGlobs: _agentGlobs, ...fields } = parsed.rule
  return fields
}

const canon = (value: unknown): string =>
  JSON.stringify(value, (_key, item: unknown) =>
    item !== null && typeof item === 'object' && !Array.isArray(item) ? Object.fromEntries(Object.entries(item).sort(([a], [b]) => (a < b ? -1 : 1))) : item,
  )

function ruleOf(text: string, name = 'rule'): Rule {
  const parsed = parseRule('/proj/.agents/rules/' + name + '.md', text)
  if (parsed.kind !== 'rule') throw new Error('not a rule: ' + JSON.stringify(parsed))
  return parsed.rule
}

const skipped = (text: string): string => {
  const parsed = parseRule('/r/x.md', text)
  return parsed.kind === 'skipped' ? parsed.reason : 'not skipped: ' + parsed.kind
}

/** mulberry32: the same numbers for the same seed. */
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

function pick<T>(rand: () => number, items: readonly [T, ...T[]]): T {
  return items[Math.floor(rand() * items.length)] ?? items[0]
}

function some<T>(rand: () => number, items: readonly T[], chance: number): T[] {
  const chosen = items.filter(() => rand() < chance)
  for (let index = chosen.length - 1; index > 0; index -= 1) {
    const other = Math.floor(rand() * (index + 1))
    const held = chosen[index]
    const swap = chosen[other]
    if (held === undefined || swap === undefined) continue
    chosen[index] = swap
    chosen[other] = held
  }
  return chosen
}

// --- omp's own rule files.

const PATTERN_RULES = [
  'go-add-cleanup', 'go-exp-promoted', 'go-ioutil', 'go-join-hostport', 'go-rand-v2', 'rs-box-leak', 'rs-future-prelude', 'rs-lazylock',
  'rs-match-ergonomics', 'rs-result-type', 'ts-bare-catch', 'ts-no-deprecated-leftovers', 'ts-no-dynamic-import', 'ts-no-local-is-record',
  'ts-no-return-type', 'ts-no-test-timers',
]
const AST_ONLY = ['go-bench-loop', 'go-new-expr', 'go-range-int', 'ts-no-inline-cast-access', 'ts-redundant-clear-guard']
// Each uses a lookahead, which RE2 does not have.
const NOT_RE2 = { 'ts-import-type': 2, 'ts-no-any': 1, 'ts-no-tiny-functions': 1, 'ts-promise-with-resolvers': 1, 'ts-set-map': 1 } as const

test("omp's 26 bundled rules: 16 load, 5 astCondition-only and 5 with a lookahead are skipped with their reason", () => {
  expect(BUILTIN.length).toBe(26)
  const outcome = (name: string): Parsed => parseRule('/r/' + name + '.md', BUILTIN.find((file) => file.name === name)?.text ?? '')
  for (const name of PATTERN_RULES) {
    const parsed = outcome(name)
    expect({ name, kind: parsed.kind === 'rule' ? parsed.rule.kind : parsed.kind, note: parsed.kind === 'rule' ? parsed.note : null }).toEqual({ name, kind: 'pattern', note: null })
  }
  for (const name of AST_ONLY) {
    expect({ name, outcome: outcome(name) }).toEqual({ name, outcome: { kind: 'skipped', reason: 'astCondition is unsupported, and the rule has no condition or question' } })
  }
  for (const [name, index] of Object.entries(NOT_RE2)) {
    const parsed = outcome(name)
    expect(parsed.kind === 'skipped' && parsed.reason.startsWith('condition ' + index + ' is not an RE2 pattern (')).toBe(true)
  }
  expect(PATTERN_RULES.length + AST_ONLY.length + Object.keys(NOT_RE2).length).toBe(BUILTIN.length)
})

test("omp's bundled rules read each YAML form they use: single and double quotes, escapes, comma scopes, block lists", () => {
  const rule = (name: string): Rule => ruleOf(BUILTIN.find((file) => file.name === name)?.text ?? '', name)
  const joinHostport = rule('go-join-hostport')
  expect(joinHostport.description).toBe('Build network addresses with net.JoinHostPort, not fmt.Sprintf("%s:%d", host, port) — the Sprintf form breaks on IPv6')
  expect(joinHostport.conditions).toEqual(['fmt\\.Sprintf\\("%s:%d"'])
  expect(joinHostport.scope).toEqual(['tool:edit(*.go)', 'tool:write(*.go)'])
  expect(joinHostport.interruptMode).toBe('never')
  expect(joinHostport.body.startsWith('Use \x60net.JoinHostPort(host, port)\x60')).toBe(true)
  expect(rule('go-exp-promoted').conditions).toEqual(['"golang.org/x/exp/slices"', '"golang.org/x/exp/maps"'])
  // Each entry trimmed, as omp trims it.
  expect(rule('rs-match-ergonomics').conditions).toEqual(['\\(ref mut', '\\(ref [a-z_]'])
  expect(rule('rs-future-prelude').description).toBe("Use Future not std::future::Future - it's in the prelude")
  expect(rule('ts-no-test-timers').conditions).toEqual(['Bun\\.sleep\\(', '\\bsetInterval\\(', '\\bsetTimeout\\('])
  // A comma inside braces stays in its token.
  expect(rule('ts-no-local-is-record').scope).toEqual(['tool:edit(*.{ts,tsx,mts,cts})', 'tool:write(*.{ts,tsx,mts,cts})'])
  expect(rule('go-join-hostport').patterns[0]?.test('addr := fmt.Sprintf("%s:%d", host, port)')).toBe(true)
})

test("the rule files omp's tests write read as omp reads them; the #4796 scope is refused, not repaired", () => {
  const outcome = (index: number): unknown => {
    const file = OMP_TESTS[index]
    return file === undefined ? 'missing' : fieldsOf(parseRule('/r/' + file.name + '.md', file.text))
  }
  expect(outcome(0)).toEqual({ kind: 'inert' })
  expect(outcome(1)).toEqual({ kind: 'inert' })
  expect(outcome(2)).toEqual({ kind: 'disabled' })
  expect(outcome(3)).toEqual({
    name: 'active-example', description: null, conditions: ['ACTIVE_EXAMPLE'], scope: ['tool:edit'], globs: [], agents: [],
    interruptMode: null, repeatMode: null, body: 'Active rule.', kind: 'pattern',
  })
  expect(outcome(4)).toEqual({ kind: 'inert' })
  expect(outcome(5)).toEqual({
    name: 'new-session-probe', description: 'New session probe', conditions: ['zzprobe'], scope: ['tool:read'], globs: [], agents: [],
    interruptMode: 'never', repeatMode: null, body: 'Review the probe.', kind: 'pattern',
  })
  expect(outcome(6)).toEqual({ kind: 'inert' })
  // omp parses this line as text and strips the quotes from each token; here it is a YAML error with its line.
  expect(outcome(7)).toEqual({ kind: 'skipped', reason: 'line 5 has text after its closing quote' })
  const fixed = OMP_TESTS[7]?.text.replace('scope: "text","thinking"', 'scope: ["text", "thinking"]') ?? ''
  const rule = ruleOf(fixed, 'fix-failures-now')
  expect(rule.scope).toEqual(['text', 'thinking'])
  // RE2 reads the leading (?i) itself, which omp translates for JavaScript.
  expect(rule.patterns[0]?.test('Pre-existing mismatch')).toBe(true)
  expect(applies(rule, { source: 'thinking', agent: 'main' })).toBe(true)
})

test("the file /omfg writes in omp's own shape (assembleRuleMarkdown) loads, its name key unread", () => {
  const text = ['---', 'name: no-todo', 'description: "Flags a TODO"', 'condition: "TODO"', 'question: "Does the output leave a TODO?"', 'scope: "tool:write(*.go)"', '---', '', 'Finish the work.'].join('\n')
  expect(fieldsOf(parseRule('/r/other-name.md', text))).toEqual({
    name: 'other-name', description: 'Flags a TODO', conditions: ['TODO'], scope: ['tool:write(*.go)'], globs: [], agents: [],
    interruptMode: null, repeatMode: null, body: 'Finish the work.', kind: 'judged', question: 'Does the output leave a TODO?',
  })
})

// --- What is refused, and why.

test('a file that leaves the YAML subset or gives a field the wrong type is skipped with its line and reason', () => {
  const file = (...lines: string[]): string => ['---', ...lines, '---', 'Body.'].join('\n')
  expect(skipped('---\ncondition: x\nBody.')).toBe('the frontmatter opened on line 1 never closes with ---')
  expect(skipped(file('scope:', '  text: true'))).toBe('line 3 is indented outside a list; nested values are not read')
  expect(skipped(file('description: |', '  more'))).toBe('line 2 block scalars (| and >) are not read; put the value on one line, in quotes')
  expect(skipped(file('condition: *.rs'))).toBe('line 2 anchors, aliases and tags (&, *, !) are not read; quote the value')
  expect(skipped(file('condition: "a\\qb"'))).toBe('line 2 has an unknown escape \\q')
  expect(skipped(file('condition: "open'))).toBe('line 2 opens a quote that does not close on its line')
  expect(skipped(file('condition: [a, b'))).toBe('line 2 opens a [ list that does not close on its line')
  expect(skipped(file('condition: [a, [b]]'))).toBe('line 2 nests a list or mapping inside [ ], which is not read')
  expect(skipped(file('condition: x', 'condition: y'))).toBe('line 3 repeats the key condition')
  expect(skipped(file('interrupt-mode: never', 'interruptMode: always'))).toBe('line 3 repeats the key interruptMode')
  expect(skipped(file('condition:', '  - a', '   - b'))).toBe('line 4 does not line up with the list item above')
  expect(skipped(file('just text'))).toBe('line 2 is not "key: value"')
  expect(skipped(file('condition: [true]'))).toBe('condition must be text or a list of text')
  expect(skipped(file('condition: x', 'interruptMode: sometimes'))).toBe('interruptMode must be one of: never, prose-only, tool-only, always')
  expect(skipped(file('condition: x', 'repeatMode: twice'))).toBe('repeatMode must be one of: once, after-gap, always')
  expect(skipped(file('enabled: maybe', 'condition: x'))).toBe('enabled must be true or false')
  expect(skipped(file('condition: x(?=y)'))).toMatch(/^condition 1 is not an RE2 pattern \(/)
  expect(skipped(file('condition: x', 'scope: tool:edit(*.ts'))).toBe('scope "tool:edit(*.ts" is not text, thinking, tool, tool:<name> or <name>, with an optional (<path glob>)')
  expect(skipped(file('condition: x', 'scope: tool:edit({a)'))).toBe('scope "tool:edit({a)": its path glob has a { that does not close')
  expect(skipped(file('condition: x', 'globs: ["src/[a"]'))).toBe('glob 1 has a [ class that does not close')
  expect(skipped(file('astCondition: "foo($A)"'))).toBe('astCondition is unsupported, and the rule has no condition or question')
  expect(skipped(file('astCondition: "foo($A)"', 'question: Is it?'))).toBe('astCondition is unsupported, and without it the question would be asked of all output in scope')
  expect(skipped('---\ncondition: x\n---\n  \n')).toBe('the rule has no text after its frontmatter')
})

test('astCondition beside a condition loads the rule without it, with a note; enabled: false is quiet', () => {
  const parsed = parseRule('/r/x.md', '---\ncondition: TODO\nastCondition: "foo($A)"\n---\nBody.')
  expect(parsed.kind === 'rule' ? [parsed.rule.conditions, parsed.note] : parsed).toEqual([['TODO'], 'astCondition is unsupported; its condition still applies'])
  expect(parseRule('/r/x.md', '---\nenabled: false\ncondition: "(?=broken"\n---\nBody.')).toEqual({ kind: 'disabled' })
})

test("omp's spellings: kebab-case keys, the legacy trigger key, glob-looking conditions, a BOM and CRLF", () => {
  const rule = ruleOf('\u{FEFF}---\r\nttsr_trigger: "*.rs"\r\ninterrupt-mode: never\r\nrepeat-mode: after-gap\r\n---\r\nNo unwrap.\r\n')
  expect(fieldsOf({ kind: 'rule', rule, note: null })).toEqual({
    name: 'rule', description: null, conditions: ['.*'], scope: ['tool:edit(*.rs)', 'tool:write(*.rs)'], globs: [], agents: [],
    interruptMode: 'never', repeatMode: 'after-gap', body: 'No unwrap.', kind: 'pattern',
  })
  expect(ruleOf('---\ncondition: "*.rs"\nscope: text\n---\nx').scope).toEqual(['text', 'tool:edit(*.rs)', 'tool:write(*.rs)'])
  expect(ruleOf('---\ncondition: [TODO, "*.rs"]\n---\nx').conditions).toEqual(['TODO'])
})

// --- Where a rule reads.

test('applies: the default scope is prose and every tool, not reasoning; tokens name tools in any case and paths by glob', () => {
  const at = (rule: Rule, target: Target): boolean => applies(rule, target)
  const tool = (name: string, ...paths: string[]): Target => ({ source: 'tool', tool: name, paths, agent: 'main' })
  const unscoped = ruleOf('---\ncondition: x\n---\nb')
  expect([at(unscoped, { source: 'text', agent: 'main' }), at(unscoped, { source: 'thinking', agent: 'main' }), at(unscoped, tool('Bash'))]).toEqual([true, false, true])

  const scoped = ruleOf('---\ncondition: x\nscope: ["tool:edit(*.{ts,tsx})", bash, "tool(docs/**)"]\n---\nb')
  expect(at(scoped, tool('Edit', '/proj/src/a.ts'))).toBe(true)
  expect(at(scoped, tool('edit', 'C:\\proj\\b.tsx'))).toBe(true)
  expect(at(scoped, tool('Edit', '/proj/src/a.js'))).toBe(false)
  expect(at(scoped, tool('Write', '/proj/src/a.ts'))).toBe(false)
  expect(at(scoped, tool('Bash'))).toBe(true)
  expect(at(scoped, tool('Read', 'docs/a/b.md'))).toBe(true)
  expect(at(scoped, tool('Read', '/proj/docs/a/b.md'))).toBe(false)
  expect(at(scoped, { source: 'text', agent: 'main' })).toBe(false)

  const globbed = ruleOf('---\ncondition: x\nglobs: ["src/**", "[!.]*.md"]\n---\nb')
  expect(at(globbed, tool('Write', 'src/a/b.go'))).toBe(true)
  expect(at(globbed, tool('Write', '/proj/README.md'))).toBe(true)
  expect(at(globbed, tool('Write', '/proj/.hidden.md'))).toBe(false)
  expect(at(globbed, tool('Write', 'lib/a.go'))).toBe(false)
  expect(at(globbed, { source: 'text', agent: 'main' })).toBe(false)

  const agents = ruleOf('---\ncondition: x\nagents: "Main, explore*"\n---\nb')
  expect(agents.agents).toEqual(['main', 'explore*'])
  expect([at(agents, { source: 'text', agent: 'main' }), at(agents, { source: 'text', agent: 'Explore-2' }), at(agents, { source: 'text', agent: 'plan' })]).toEqual([true, true, false])
})

// --- The round trip /omfg relies on.

const CHARS: readonly [string, ...string[]] = [
  'a', 'b', 'Z', '0', '9', ' ', ' ', '_', '-', '.', ':', '#', '"', "'", '\\', '/', '[', ']', '{', '}', ',', '*', '?', '&', '!', '|', '>', '%', '@',
  '\x60', '~', '\t', '\n', 'é', '漢', '😀', '\u{2028}', '\x00', '\x7f', '\x85', '---',
]
const randomText = (rand: () => number, max: number): string => Array.from({ length: Math.floor(rand() * max) }, () => pick(rand, CHARS)).join('')
const nonEmpty = (text: string, fallback: string): string => (text.trim() === '' ? fallback : text.trim())

const PATTERNS: readonly [string, ...string[]] = ['(?i)pre.existing', '\\bfoo\\b', 'a{1,3}', '[^"]+', 'x|y', '(?m)^---$', '.*', '"io/ioutil"', 'type\\s+Result<[A-Za-z_]\\w*>\\s*=']
const SCOPES = ['text', 'thinking', 'tool', 'toolcall', 'tool:edit', 'tool:write(*.ts)', 'bash', 'Edit(*.{ts,tsx})', 'tool:read(src/**)', 'tool(*.md)', 'write(**/*.go)']
const GLOBS = ['*.ts', 'src/**/*.go', '**/*.{md,mdx}', '[!.]*', 'a?c', 'docs/**']
const AGENTS = ['main', 'explore*', '{plan,general-purpose}', 'sub']

/** Fields as parseRule returns them: trimmed, without repeats, a pattern rule with a condition. */
function randomFields(rand: () => number): RuleFields {
  const conditions = [...new Set(some(rand, [...PATTERNS, ...Array.from({ length: 3 }, () => RE2JS.quote(nonEmpty(randomText(rand, 12), 'w')))], 0.3))]
  const isJudged = rand() < 0.4
  if (!isJudged && conditions.length === 0) conditions.push(pick(rand, PATTERNS))
  const base = {
    name: nonEmpty(randomText(rand, 0), 'rule-' + Math.floor(rand() * 1000)),
    description: rand() < 0.3 ? null : randomText(rand, 30),
    conditions,
    scope: some(rand, SCOPES, 0.25),
    globs: some(rand, GLOBS, 0.2),
    agents: some(rand, AGENTS, 0.2),
    interruptMode: rand() < 0.5 ? null : pick(rand, INTERRUPT_MODES),
    repeatMode: rand() < 0.5 ? null : pick(rand, REPEAT_MODES),
    body: nonEmpty(Array.from({ length: 1 + Math.floor(rand() * 4) }, () => randomText(rand, 20)).join('\n').replaceAll('\r', ''), 'Use the safer pattern.'),
  }
  return isJudged ? { ...base, kind: 'judged', question: nonEmpty(randomText(rand, 30), 'Does it?') } : { ...base, kind: 'pattern' }
}

test('property: serializeRule then parseRule gives back the same fields (seeded)', () => {
  const seed = 0x0bf6a11
  const rand = generator(seed)
  const failures: string[] = []
  for (let index = 0; index < 400; index += 1) {
    const fields = randomFields(rand)
    const text = serializeRule(fields)
    const back = fieldsOf(parseRule('/proj/.agents/rules/' + fields.name + '.md', text))
    if (canon(back) !== canon(fields)) failures.push('seed ' + seed + ' case ' + index + ': ' + JSON.stringify({ text, back }))
  }
  expect(failures).toEqual([])
})

/** The same fields in another YAML spelling: plain, single-quoted or JSON values, [ ] or "- " lists, comments, kebab keys, CRLF. */
function respell(rand: () => number, fields: RuleFields): string {
  const isPlain = (text: string, inList: boolean): boolean =>
    /^[A-Za-z0-9_./(][A-Za-z0-9_./():*?{} -]*$/.test(text) && text === text.trim() && !/: | #|:$/.test(text) &&
    !['true', 'false', 'null', 'True', 'False', 'Null', 'TRUE', 'FALSE', 'NULL'].includes(text) && !(inList && /[,{}[\]]/.test(text))
  const scalar = (text: string, inList: boolean): string => {
    const choice = rand()
    if (choice < 0.3 && isPlain(text, inList)) return text
    if (choice < 0.6 && !/[\n\r\x85\u{2028}\u{2029}]/u.test(text)) return "'" + text.replaceAll("'", "''") + "'"
    return JSON.stringify(text)
  }
  const lines: string[] = ['---']
  const key = (name: string, kebab: string): string => (rand() < 0.5 ? kebab : name)
  const listOf = (name: string, items: readonly string[]): void => {
    if (items.length === 0) return
    const choice = rand()
    if (choice < 0.3) {
      lines.push(name + ':', '# a comment line')
      for (const item of items) lines.push('  - ' + scalar(item, false))
    } else if (choice < 0.6 || items.length > 1) lines.push(name + ': [' + items.map((item) => scalar(item, true)).join(', ') + '] # trailing')
    else lines.push(name + ': ' + scalar(items[0] ?? '', false))
  }
  if (fields.description !== null) lines.push('description: ' + scalar(fields.description, false))
  listOf('condition', fields.conditions)
  if (fields.kind === 'judged') lines.push('question: ' + scalar(fields.question, false))
  // A scope or agents string may join its tokens with commas, as omp's bundled rules do.
  if (fields.scope.length > 1 && rand() < 0.3) lines.push('scope: ' + JSON.stringify(fields.scope.join(', ')))
  else listOf('scope', fields.scope)
  listOf('globs', fields.globs)
  listOf('agents', fields.agents)
  if (fields.interruptMode !== null) lines.push(key('interruptMode', 'interrupt-mode') + ': ' + fields.interruptMode)
  if (fields.repeatMode !== null) lines.push(key('repeatMode', 'repeat-mode') + ': ' + fields.repeatMode)
  lines.push('', '---', '', fields.body)
  return lines.join(rand() < 0.3 ? '\r\n' : '\n')
}

test('property: every YAML spelling the subset reads gives the same fields, and reserializing is idempotent (seeded)', () => {
  const seed = 0x5be11
  const rand = generator(seed)
  const failures: string[] = []
  for (let index = 0; index < 400; index += 1) {
    const fields = randomFields(rand)
    const text = respell(rand, fields)
    const parsed = parseRule('/r/' + fields.name + '.md', text)
    if (canon(fieldsOf(parsed)) !== canon(fields)) failures.push('seed ' + seed + ' case ' + index + ': ' + JSON.stringify({ text, parsed: fieldsOf(parsed) }))
  }
  for (const file of [...BUILTIN, ...OMP_TESTS]) {
    const parsed = parseRule('/r/' + file.name + '.md', file.text)
    if (parsed.kind !== 'rule') continue
    const again = parseRule('/r/' + file.name + '.md', serializeRule(parsed.rule))
    if (canon(fieldsOf(again)) !== canon(fieldsOf(parsed))) failures.push(file.name + ' changed when written back')
  }
  expect(failures).toEqual([])
})

// --- The loader.

type Node = { readonly text: string } | { readonly link: string } | { readonly dir: true } | { readonly fail: string }

/** A file system in memory: what the loader read and listed, and a switch for HOME. */
function host(nodes: Readonly<Record<string, Node>>, home: string | null = '/home/u'): Host & { readonly lists: string[]; readonly reads: string[] } {
  const lists: string[] = []
  const reads: string[] = []
  const parent = (path: string): string => path.slice(0, path.lastIndexOf('/'))
  const stat = (node: Node | undefined, isLink: boolean): FsEntry['kind'] => (node === undefined ? 'other' : 'dir' in node ? 'dir' : isLink ? 'other' : 'file')
  const textOf = (path: string): string | undefined => {
    const node = nodes[path]
    if (node === undefined) return undefined
    if ('text' in node) return node.text
    return 'link' in node ? textOf(node.link) : undefined
  }
  return {
    lists,
    reads,
    fs: {
      list: async (path) => {
        lists.push(path)
        const own = nodes[path]
        if (own !== undefined && 'fail' in own) throw new Error('fs.list failed: ' + own.fail)
        const names = Object.keys(nodes).filter((name) => parent(name) === path)
        if (names.length === 0 && own === undefined) throw new Error('fs.list failed: ENOENT')
        return names.map((name): FsEntry => {
          const node = nodes[name]
          const isLink = node !== undefined && 'link' in node
          return { name: name.slice(path.length + 1), kind: stat(node, isLink), size: textOf(name)?.length ?? 0, mtimeMs: 1, isLink }
        })
      },
      read: async (path) => {
        reads.push(path)
        const text = textOf(path)
        if (text === undefined) throw new Error('fs.read failed: ENOENT')
        return text
      },
      // As the engine answers: a link that leads nowhere is other; a refused look rejects.
      stat: async (path): Promise<FsStat> => {
        const node = nodes[path]
        const target = node !== undefined && 'link' in node ? nodes[node.link] : node
        if (target !== undefined && 'fail' in target) throw new Error('fs.stat failed: ' + target.fail)
        const text = textOf(path)
        return text === undefined ? { kind: 'other', size: 0, mtimeMs: 0, isLink: true } : { kind: 'file', size: text.length, mtimeMs: 1, isLink: true }
      },
    },
    session: { root: async () => '/proj' },
    env: { get: async (name) => (name === 'HOME' && home !== null ? home : undefined) },
  }
}

const P = '/proj/.agents/rules/'
const H = '/home/u/.agents/rules/'
const GOOD = '---\ncondition: TODO\nscope: text\n---\nFinish it.'
const NODES: Readonly<Record<string, Node>> = {
  [P + 'a-good.md']: { text: GOOD },
  [P + 'b-broken.md']: { text: '---\ncondition: x\nBody.' },
  [P + 'c-ast.md']: { text: '---\ncondition: TODO\nastCondition: "foo($A)"\n---\nBody.' },
  [P + 'd-inert.md']: { text: '---\ndescription: only for omp\n---\nBody.' },
  [P + 'e-off.md']: { text: '---\nenabled: false\ncondition: x\n---\nBody.' },
  [P + 'f-big.md']: { text: '---\ncondition: x\n---\n' + 'x'.repeat(MAX_BYTES) },
  [P + 'g-link.md']: { link: '/elsewhere/g.md' },
  '/elsewhere/g.md': { text: '---\nquestion: Is a test skipped?\n---\nRun every test.' },
  [P + 'h-dangling.md']: { link: '/elsewhere/gone.md' },
  [P + 'i-refused.md']: { link: '/elsewhere/i.md' },
  '/elsewhere/i.md': { fail: 'EACCES' },
  [P + 'notes.txt']: { text: 'not a rule' },
  [P + 'sub.md']: { dir: true },
  [H + 'a-good.md']: { text: '---\ncondition: HOME\n---\nShadowed.' },
  [H + 'z-home.md']: { text: GOOD },
  '/abs/omfg': { fail: 'EACCES' },
}
const ALL_ON = parse({ stream_rules: true, judged_rules: true, omfg: true, omfg_rule_dir: '/abs/omfg' }).config

test('the loader reads each folder in order: the first rule of a name wins, and each fault is listed with its short path', async () => {
  const book = rulesFor(ALL_ON, new Receipts())
  if (book === null) throw new Error('no book')
  const set = await loadRules(host(NODES), book)
  expect(set.rules.map((rule) => [rule.name, rule.path])).toEqual([
    ['a-good', P + 'a-good.md'],
    ['c-ast', P + 'c-ast.md'],
    ['g-link', P + 'g-link.md'],
    ['z-home', H + 'z-home.md'],
  ])
  expect(set.skipped).toEqual([
    { file: '.agents/rules/b-broken.md', reason: 'the frontmatter opened on line 1 never closes with ---' },
    { file: '.agents/rules/f-big.md', reason: 'is larger than 64 KiB' },
    { file: '.agents/rules/h-dangling.md', reason: 'is a link that leads to no file' },
    { file: '.agents/rules/i-refused.md', reason: 'is a link that could not be followed: fs.stat failed: EACCES' },
    { file: '/abs/omfg', reason: 'could not be listed: fs.list failed: EACCES' },
  ])
  expect(set.notes).toEqual([{ file: '.agents/rules/c-ast.md', reason: 'astCondition is unsupported; its condition still applies' }])
  expect(set.inert).toBe(1)
  expect(set.folders).toEqual(['/proj/.agents/rules', '/home/u/.agents/rules', '/abs/omfg'])
})

test('every rule feature that is on lists the faults in /modpack: files that did not load first, then partial ones, then the inert count', async () => {
  const receipts = new Receipts()
  const book = rulesFor(ALL_ON, receipts)
  if (book === null) throw new Error('no book')
  await loadRules(host(NODES), book)
  const lines = [
    'rule file .agents/rules/b-broken.md skipped: the frontmatter opened on line 1 never closes with ---',
    'rule file .agents/rules/f-big.md skipped: is larger than 64 KiB',
    'rule file .agents/rules/h-dangling.md skipped: is a link that leads to no file',
    'rule file .agents/rules/i-refused.md skipped: is a link that could not be followed: fs.stat failed: EACCES',
    'rule file /abs/omfg skipped: could not be listed: fs.list failed: EACCES',
    'rule file .agents/rules/c-ast.md: astCondition is unsupported; its condition still applies',
    '1 rule file has no condition or question, so no feature here applies it',
  ]
  for (const id of ['stream_rules', 'judged_rules', 'omfg'] as const) expect(receipts.standing(id)).toEqual({ kind: 'running', note: null, fallbacks: lines, dropped: 0 })
  expect(receipts.standing('stop_gate')).toEqual({ kind: 'running', note: null, fallbacks: [], dropped: 0 })
})

test('rulesFor: none while every rule feature is off; the folders of the ones on, each once, rule dirs before /omfg', () => {
  expect(rulesFor(parse({ stop_gate: true }).config, new Receipts())).toBe(null)
  expect(rulesFor(parse({ omfg: true }).config, new Receipts())?.dirs).toEqual([{ root: 'project', path: '.agents/rules' }])
  expect(rulesFor(ALL_ON, new Receipts())?.dirs).toEqual([
    { root: 'project', path: '.agents/rules' },
    { root: 'home', path: '.agents/rules' },
    { root: 'absolute', path: 'abs/omfg' },
  ])
})

test('ruleFolder: a relative dir under the project root, ~/ under HOME, an absolute one as written; none without HOME', async () => {
  const $ = host({})
  expect(await ruleFolder($, { root: 'project', path: '.agents/rules' })).toBe('/proj/.agents/rules')
  expect(await ruleFolder($, { root: 'project', path: '' })).toBe('/proj')
  expect(await ruleFolder($, { root: 'home', path: '.agents/rules' })).toBe('/home/u/.agents/rules')
  expect(await ruleFolder($, { root: 'absolute', path: 'abs/omfg' })).toBe('/abs/omfg')
  expect(await ruleFolder(host({}, null), { root: 'home', path: 'x' })).toBe(null)
  const set = await loadRules(host({}, null), new RuleBook([{ root: 'home', path: '.agents/rules' }], () => {}))
  expect(set.skipped).toEqual([{ file: '~/.agents/rules', reason: 'HOME is not set' }])
  expect(set.folders).toEqual([])
})

test('a folder of more than 256 rule files reads the first 256 by name and says so', async () => {
  const nodes: Record<string, Node> = {}
  for (let index = 0; index <= MAX_FILES; index += 1) nodes[P + 'r' + String(index).padStart(3, '0') + '.md'] = { text: GOOD }
  const set = await loadRules(host(nodes), new RuleBook([{ root: 'project', path: '.agents/rules' }], () => {}))
  expect(set.rules.length).toBe(MAX_FILES)
  expect(set.rules.at(-1)?.name).toBe('r255')
  expect(set.skipped).toEqual([{ file: '.agents/rules', reason: 'holds 257 rule files; the first 256 were read' }])
})

test('the rules are read once per load: calls share a read under way, and forget() makes the next call read again', async () => {
  const reports: RuleSet[] = []
  const book = new RuleBook([{ root: 'project', path: '.agents/rules' }], (set) => reports.push(set))
  const $ = host({ [P + 'a.md']: { text: GOOD } })
  const [first, second] = await Promise.all([loadRules($, book), loadRules($, book)])
  expect(first).toBe(second)
  expect(await loadRules($, book)).toBe(first)
  expect([$.lists.length, $.reads.length, reports.length]).toEqual([1, 1, 1])
  expect([book.reads(P + 'a.md'), book.reads(P + 'new.md'), book.reads(P + 'notes.txt'), book.reads('/proj/a.md')]).toEqual([true, true, false, false])
  book.forget()
  expect(await loadRules($, book)).not.toBe(first)
  expect([$.lists.length, $.reads.length, reports.length]).toEqual([2, 2, 2])
})

// --- The watch, through the engine's events.

/** Answers the fs and session calls the loader makes from the files given, as the engine beneath the pack would. */
function world(on: On, nodes: Readonly<Record<string, Node>>): Host & { readonly lists: string[]; readonly reads: string[] } {
  const memory = host(nodes)
  mock.env(on, { HOME: '/home/u' })
  on('session.root', () => ({ value: '/proj' }))
  on('fs.list', ($$, e) => memory.fs.list(e.path).then((value) => ({ value: [...value] }), (error: unknown) => ({ deny: String(error instanceof Error ? error.message : error) })))
  on('fs.read', ($$, e) => memory.fs.read(e.path).then((value) => ({ value }), (error: unknown) => ({ deny: String(error instanceof Error ? error.message : error) })))
  on('fs.stat', ($$, e) => memory.fs.stat(e.path).then((value) => ({ value }), (error: unknown) => ({ deny: String(error instanceof Error ? error.message : error) })))
  return memory
}

test('off: with no rule feature on, the pack watches nothing at session start', async ($, on) => {
  world(on, { [P + 'a.md']: { text: GOOD } })
  on('classic.SessionStart', () => ({ additionalContext: ['beneath'] }))
  expect(await $.classic.SessionStart({ source: 'startup' })).toEqual({ additionalContext: ['beneath'] })
})

test('on: each session start reads the rule folders again and asks the session to watch them', { options: { stream_rules: true } }, async ($, on) => {
  const memory = world(on, { [P + 'a.md']: { text: GOOD } })
  on('classic.SessionStart', () => ({ additionalContext: ['beneath'] }))
  expect(await $.classic.SessionStart({ source: 'startup' })).toEqual({ additionalContext: ['beneath'], watchPaths: ['/proj/.agents/rules', '/home/u/.agents/rules'] })
  expect(memory.lists).toEqual(['/proj/.agents/rules', '/home/u/.agents/rules'])
  expect(memory.reads).toEqual([P + 'a.md'])
  await $.classic.SessionStart({ source: 'clear' })
  expect(memory.reads).toEqual([P + 'a.md', P + 'a.md'])
})

test('watchRules: a change to a rule file in a folder read drops the rules read; any other change keeps them', async ($, on) => {
  const book = new RuleBook([{ root: 'project', path: '.agents/rules' }], () => {})
  watchRules(on, book)
  // Beneath the hook under test; a matcher, since this module holds it too.
  on('classic.FileChanged', { file_path: /^/ }, () => ({}))
  const $$ = host({ [P + 'a.md']: { text: GOOD } })
  await loadRules($$, book)
  await $.classic.FileChanged({ file_path: '/proj/other/a.md', event: 'change' })
  await $.classic.FileChanged({ file_path: P + 'notes.txt', event: 'change' })
  await loadRules($$, book)
  expect($$.lists.length).toBe(1)
  await $.classic.FileChanged({ file_path: P + 'b.md', event: 'add' })
  await loadRules($$, book)
  expect($$.lists.length).toBe(2)
})
