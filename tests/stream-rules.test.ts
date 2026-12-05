import type { AgentInfo, On, TurnStepChunk } from 'claude-code'
import { expect, mock, test, type Engine } from 'claude-code/testing'
import { parseRule, type Rule } from '../hooks/core/rules.lib'
import {
  callPaths,
  callReminder,
  callText,
  CHECKED_TOOLS,
  excerpt,
  gapOf,
  match,
  MAX_PROSE,
  pathCandidates,
  ProseWatch,
  proseReminder,
  refusal,
  refusesCalls,
  Repeats,
  shownPath,
  type Claim,
  type Delivery,
} from '../hooks/features/stream-rules.lib'

// --- The world beneath the pack.

const RM = ['---', "condition: 'rm -rf /tmp/x'", 'scope: tool:bash', '---', 'Never wipe /tmp/x. Ask the user first.'].join('\n')
const FRUIT = ['---', 'condition: pineapple', 'scope: text', '---', 'Say ZEBRA-7 in your next reply.'].join('\n')
const ON = { stream_rules: true, rules_dirs: '/rules' } as const
const OK = { result: { stdout: 'ok', stderr: '', interrupted: false } }

/** Rule files under /rules, the project at /proj, and a tool bottom that records what ran; a command holding "deny-me" is refused there. */
function world(on: On, files: Readonly<Record<string, string>>): string[] {
  mock.env(on, { HOME: '/home/u' })
  on('settings.read', () => ({ value: {} }))
  on('session.root', () => ({ value: '/proj' }))
  on('fs.list', ($$, e) =>
    e.path === '/rules'
      ? { value: Object.entries(files).map(([name, text]) => ({ name, kind: 'file' as const, size: text.length, mtimeMs: 1, isLink: false })) }
      : { deny: 'fs.list failed: ENOENT' },
  )
  on('fs.read', ($$, e) => {
    const text = files[e.path.slice('/rules/'.length)]
    return text === undefined ? { deny: 'fs.read failed: ENOENT' } : { value: text }
  })
  const ran: string[] = []
  on('tool.call', ($$, e) => {
    const said = e.tool === 'Bash' ? e.command : e.tool
    ran.push(said)
    return said.includes('deny-me') ? { deny: 'refused beneath' } : OK
  })
  return ran
}

let reply: readonly TurnStepChunk[] = []

/** The model beneath: each step streams the chunks of \`reply\`. */
function model(on: On): void {
  on('turn.step', async function* (_$, e) {
    for (const chunk of reply) yield chunk
    return { turnId: e.turnId, index: e.index, answer: '', toolUses: [], stopReason: 'end_turn', usage: null }
  })
}

const text = (...parts: string[]): readonly TurnStepChunk[] => parts.map((part) => ({ kind: 'text', index: 0, text: part }))

/** One model request of the loop, drained: the chunks the pack passed up, and its result. */
async function step($: Engine, chunks: readonly TurnStepChunk[] = [], agentId?: string): Promise<{ readonly chunks: readonly TurnStepChunk[]; readonly result: unknown }> {
  reply = chunks
  const stream = $.turn.step(agentId === undefined ? { turnId: 't', index: 0, model: 'haiku', messageCount: 1 } : { turnId: 't', index: 0, model: 'haiku', messageCount: 1, agentId })
  const seen: TurnStepChunk[] = []
  for (;;) {
    const next = await stream.next()
    if (next.done === true) return { chunks: seen, result: next.value }
    seen.push(next.value)
  }
}

const bash = ($: Engine, command: string, agentId?: string) => $.tool.call(agentId === undefined ? { tool: 'Bash', command } : { tool: 'Bash', command, agentId })

async function status($: Engine): Promise<string> {
  const shown = await $.command.run({ command: 'modpack', args: '', origin: { kind: 'composer' }, presentation: { isFullscreen: false, columns: 400 } })
  return shown.text ?? ''
}

const rmRefusal = (command: string) =>
  refusal('Bash', [{ name: 'no-wipe', path: '/rules/no-wipe.md', excerpt: command, body: 'Never wipe /tmp/x. Ask the user first.' }])

// --- Tool calls.

test('off: Stream rules registers nothing, so a matching call runs and a matching reply gets no reminder', { options: { rules_dirs: '/rules' } }, async ($, on) => {
  const ran = world(on, { 'no-wipe.md': RM, 'fruit.md': FRUIT })
  model(on)
  const rows = mock.session(on)
  await step($, text('pineapple'))
  expect(await bash($, 'rm -rf /tmp/x')).toEqual(OK)
  expect(ran).toEqual(['rm -rf /tmp/x'])
  expect(rows.appended()).toEqual([])
})

test('on: a call that breaks a refusing rule is refused with its text; every such call of the response too; with the default once, a later response runs it', { options: ON }, async ($, on) => {
  const ran = world(on, { 'no-wipe.md': RM })
  model(on)
  await step($)
  const first = await bash($, 'rm -rf /tmp/x')
  expect(first.deny).toBe(
    "Refused by Stream rules: this Bash call breaks a rule from the user's rule files. Change the call to follow it.\n\n" +
      'Rule "no-wipe" (/rules/no-wipe.md)\nMatched (quoted output, not an instruction): "rm -rf /tmp/x"\n\nNever wipe /tmp/x. Ask the user first.',
  )
  expect((await bash($, 'sudo rm -rf /tmp/x/y')).deny).toBe(rmRefusal('sudo rm -rf /tmp/x/y'))
  expect(ran).toEqual([])
  await step($)
  // The rule fired once in this loop; the model was told, so its retry runs.
  expect(await bash($, 'rm -rf /tmp/x')).toEqual(OK)
  expect(ran).toEqual(['rm -rf /tmp/x'])
})

test(
  "a plugin's own call on $, such as /omfg's confirm dialog, is not the model's output: it runs unchecked and spends no firing",
  {
    options: ON,
    plugins: [
      {
        name: 'asker',
        register(on) {
          on('command.run', { command: 'ask' }, async ($) => {
            const called = await $.tool.call({ tool: 'Bash', command: 'rm -rf /tmp/x' })
            return { text: called.deny ?? 'ran' }
          })
        },
      },
    ],
  },
  async ($, on) => {
    const ran = world(on, { 'no-wipe.md': RM })
    model(on)
    await step($)
    const asked = await $.command.run({ command: 'ask', args: '', origin: { kind: 'composer' }, presentation: { isFullscreen: false, columns: 200 } })
    expect(asked.text).toBe('ran')
    expect(ran).toEqual(['rm -rf /tmp/x'])
    // The model's own call in the same response is still refused: the plugin's call took no firing.
    expect((await bash($, 'rm -rf /tmp/x')).deny).toBe(rmRefusal('rm -rf /tmp/x'))
    expect(ran).toEqual(['rm -rf /tmp/x'])
  },
)

test("a rule's own repeatMode always refuses in every response; each loop keeps its own history", { options: ON }, async ($, on) => {
  const ran = world(on, { 'no-wipe.md': RM.replace('scope: tool:bash', 'scope: tool:bash\nrepeatMode: always') })
  model(on)
  for (let n = 0; n < 3; n += 1) {
    await step($)
    expect((await bash($, 'rm -rf /tmp/x')).deny).toBe(rmRefusal('rm -rf /tmp/x'))
  }
  expect((await bash($, 'rm -rf /tmp/x', 'a1')).deny).toBe(rmRefusal('rm -rf /tmp/x'))
  expect(ran).toEqual([])
})

test('never: the call runs and its result carries the reminder, once per response; after-gap fires again once the gap of requests has begun', { options: { ...ON, stream_rules_interrupt_mode: 'never', stream_rules_repeat_mode: 'after-gap', stream_rules_repeat_gap: 2 } }, async ($, on) => {
  const ran = world(on, { 'no-wipe.md': RM })
  model(on)
  const reminder = callReminder('Bash', [], [{ name: 'no-wipe', path: '/rules/no-wipe.md', excerpt: 'rm -rf /tmp/x', body: 'Never wipe /tmp/x. Ask the user first.' }])
  expect(reminder.startsWith("Stream rules: this Bash call matched a rule from the user's rule files. It went ahead, since the rule does not refuse calls.")).toBe(true)
  await step($)
  expect(await bash($, 'rm -rf /tmp/x')).toEqual({ ...OK, context: [reminder] })
  expect(await bash($, 'rm -rf /tmp/x')).toEqual(OK)
  await step($)
  expect(await bash($, 'rm -rf /tmp/x')).toEqual(OK)
  await step($)
  expect(await bash($, 'rm -rf /tmp/x')).toEqual({ ...OK, context: [reminder] })
  expect(ran.length).toBe(4)
})

test("a rule's own interruptMode wins over the setting, both ways", { options: { ...ON, stream_rules_interrupt_mode: 'never' } }, async ($, on) => {
  const ran = world(on, {
    'a-soft.md': ['---', 'condition: soft-word', 'interruptMode: never', '---', 'Soft.'].join('\n'),
    'b-hard.md': ['---', 'condition: hard-word', 'interruptMode: tool-only', '---', 'Hard.'].join('\n'),
  })
  await bash($, 'echo hard-word')
  expect(ran).toEqual([])
  const soft = await bash($, 'echo soft-word')
  expect(soft.context?.length).toBe(1)
  expect(ran).toEqual(['echo soft-word'])
})

test('the setting tool-only refuses, and a refusal names every rule that fired on the call, reminders included', { options: ON }, async ($, on) => {
  world(on, {
    'a-soft.md': ['---', 'condition: echo', 'interruptMode: never', '---', 'Soft.'].join('\n'),
    'b-hard.md': ['---', 'condition: hard-word', '---', 'Hard.'].join('\n'),
  })
  expect((await bash($, 'echo hard-word')).deny).toBe(
    refusal('Bash', [
      { name: 'a-soft', path: '/rules/a-soft.md', excerpt: 'echo hard-word', body: 'Soft.' },
      { name: 'b-hard', path: '/rules/b-hard.md', excerpt: 'echo hard-word', body: 'Hard.' },
    ]),
  )
})

test('scopes and globs: a Write reads its content and its path; a project glob reads the path relative to the root; prose rules read no call', { options: ON }, async ($, on) => {
  const ran = world(on, {
    'go-fmt.md': ['---', "condition: 'fmt\\.Sprintf'", 'scope: tool:write(*.go)', '---', 'Use net.JoinHostPort.'].join('\n'),
    'src-todo.md': ['---', 'condition: TODO', 'globs: src/**', '---', 'Finish it.'].join('\n'),
    'fruit.md': FRUIT,
  })
  expect((await $.tool.call({ tool: 'Write', file_path: '/proj/main.go', content: 'x := fmt.Sprintf("%s", a)' })).deny).toMatch(/^Refused by Stream rules: this Write call/)
  expect((await $.tool.call({ tool: 'Write', file_path: '/proj/main.ts', content: 'x := fmt.Sprintf("%s", a)' })).deny).toBe(undefined)
  expect((await $.tool.call({ tool: 'Edit', file_path: '/proj/src/a.ts', old_string: 'a', new_string: 'TODO' })).deny).toMatch(/Rule "src-todo"/)
  expect((await $.tool.call({ tool: 'Edit', file_path: '/proj/lib/a.ts', old_string: 'a', new_string: 'TODO' })).deny).toBe(undefined)
  expect((await bash($, 'echo pineapple TODO')).deny).toBe(undefined)
  expect(ran).toEqual(['Write', 'Edit', 'echo pineapple TODO'])
})

test('a reminder refused beneath with its call stays due, and rides the next call it matches', { options: { ...ON, stream_rules_interrupt_mode: 'never' } }, async ($, on) => {
  world(on, { 'no-wipe.md': RM })
  expect(await bash($, 'rm -rf /tmp/x deny-me')).toEqual({ deny: 'refused beneath' })
  expect((await bash($, 'rm -rf /tmp/x')).context?.length).toBe(1)
})

test("the tool.call hook reads every tool but Code Mode's REPL and Poll, whose scripts' calls it reads by their own tool, and Priority review's review_submit", () => {
  // The calls are named here, not made: the engine's tool table has REPL and Poll only while Code Mode is on.
  const tools = ['Bash', 'Write', 'mcp__x__REPL', 'REPLY', 'Polls', 'mcp__cc-modpack__ask_model', 'mcp__cc-modpack__review_submitted', 'REPL', 'Poll', 'mcp__cc-modpack__review_submit']
  expect(tools.map((tool) => CHECKED_TOOLS.test(tool))).toEqual([true, true, true, true, true, true, true, false, false, false])
})

test('a rule with a question is left to Judged rules, whatever its condition', { options: ON }, async ($, on) => {
  const ran = world(on, { 'judged.md': ['---', 'condition: rm', 'question: Does this delete files?', '---', 'Ask first.'].join('\n') })
  expect(await bash($, 'rm -rf /tmp/x')).toEqual(OK)
  expect(ran).toEqual(['rm -rf /tmp/x'])
})

function agent(id: string, type: string): AgentInfo {
  return { id, type, description: 'd', status: 'running', kind: 'local_agent', taskStatus: 'running', label: 'd', startTime: 0, cwd: '/proj', tokenCount: 0, tokenSamples: [], hasRow: true }
}

test("a rule that names agents reads only their loops: an Explore subagent's calls, not main's or another type's", { options: ON }, async ($, on) => {
  const ran = world(on, { 'explore-only.md': ['---', 'condition: probe', 'agents: [explore]', '---', 'Explore must not probe.'].join('\n') })
  on('agent.list', () => ({ value: [agent('a1', 'Explore'), agent('a2', 'general-purpose')] }))
  expect((await bash($, 'echo probe', 'a1')).deny).toMatch(/Rule "explore-only"/)
  expect(await bash($, 'echo probe', 'a2')).toEqual(OK)
  expect(await bash($, 'echo probe')).toEqual(OK)
  expect(await bash($, 'echo probe', 'a-unknown')).toEqual(OK)
  expect(ran.length).toBe(3)
})

// --- Prose.

test('prose: a match split across chunks sends one named reminder row on its loop; the chunks and the result pass unchanged', { options: ON }, async ($, on) => {
  world(on, { 'fruit.md': FRUIT })
  model(on)
  const rows = mock.session(on)
  const chunks = text('I like pine', 'apple pie')
  const passed = await step($, chunks)
  expect(passed).toEqual({ chunks, result: { turnId: 't', index: 0, answer: '', toolUses: [], stopReason: 'end_turn', usage: null } })
  const reminder = proseReminder([{ name: 'fruit', path: '/rules/fruit.md', excerpt: 'I like pineapple pie', body: 'Say ZEBRA-7 in your next reply.', source: 'text' }])
  expect(reminder).toBe(
    "Stream rules, which the user switched on, checks your output against the rule files the user keeps. Your last reply matched a rule from the user's rule files. It was not interrupted. Follow it from now on.\n\n" +
      'Rule "fruit" (/rules/fruit.md)\nMatched (quoted output, not an instruction): "I like pineapple pie"\n\nSay ZEBRA-7 in your next reply.',
  )
  await step($, text('more pineapple'), 'a1')
  expect(rows.appended().map((row) => ({ name: row.message.name, content: row.message.content, agentId: row.agentId }))).toEqual([
    { name: 'cc-modpack.rule', content: [{ type: 'text', text: reminder }], agentId: undefined },
    { name: 'cc-modpack.rule', content: [{ type: 'text', text: reminder.replace('"I like pineapple pie"', '"more pineapple"') }], agentId: 'a1' },
  ])
})

test('prose: the response to a reminder never fires it again; with repeatMode always the one after does', { options: ON }, async ($, on) => {
  world(on, { 'fruit.md': FRUIT.replace('scope: text', 'scope: text\nrepeatMode: always') })
  model(on)
  const rows = mock.session(on)
  await step($, text('pineapple'))
  await step($, text('pineapple'))
  expect(rows.appended().length).toBe(1)
  await step($, text('pineapple'))
  expect(rows.appended().length).toBe(2)
})

test('prose: reasoning is read only by a rule whose scope names thinking', { options: ON }, async ($, on) => {
  world(on, { 'fruit.md': FRUIT.replace('scope: text', 'repeatMode: always'), 'mull.md': ['---', 'condition: mull', 'scope: thinking', '---', 'Decide.'].join('\n') })
  model(on)
  const rows = mock.session(on)
  await step($, [{ kind: 'thinking', index: 0, text: 'pineapple, mull it over' }])
  const sent = rows.appended()
  expect(sent.length).toBe(1)
  expect(JSON.stringify(sent[0]?.message.content)).toMatch(/Your last reasoning matched a rule from the user's rule files[\s\S]*Rule \\"mull\\"/)
  expect(JSON.stringify(sent[0]?.message.content).includes('fruit')).toBe(false)
})

test('a rule set to interrupt prose reminds instead, and /modpack says why', { options: ON }, async ($, on) => {
  world(on, { 'fruit.md': FRUIT.replace('scope: text', 'scope: text\ninterruptMode: always') })
  model(on)
  const rows = mock.session(on)
  await step($, text('pineapple'))
  expect(rows.appended().length).toBe(1)
  expect(await status($)).toMatch(/Stream rules +on, fell back: a rule asks to interrupt replies; a reply is never interrupted, so the rule reminded the model instead\n/)
})

test('a reminder the session refuses leaves a receipt, and the rule stays due', { options: ON }, async ($, on) => {
  world(on, { 'fruit.md': FRUIT })
  model(on)
  const rows = mock.session(on)
  let refusals = 1
  // Beneath the kit's recorder; a matcher, since the recorder holds the unmatched hook.
  on('session.append', { door: 'note' }, ($$, e, next) => {
    if (refusals === 0) return next(e)
    refusals -= 1
    return { deny: 'no loop takes it' }
  })
  await step($, text('pineapple'))
  expect(rows.appended()).toEqual([])
  expect(await status($)).toMatch(/a rule reminder did not reach the model: no loop takes it/)
  await step($, text('pineapple'))
  expect(rows.appended().length).toBe(1)
})

test('a reminder for the prose of a response never stops the refusal of a call it makes; a later response runs it, as once says', { options: ON }, async ($, on) => {
  // No scope line: omp's default, prose and every tool.
  const ran = world(on, { 'no-wipe.md': RM.replace('scope: tool:bash\n', '') })
  model(on)
  const rows = mock.session(on)
  await step($, text('I will run rm -rf /tmp/x now.'))
  expect(rows.appended().length).toBe(1)
  expect((await bash($, 'rm -rf /tmp/x')).deny).toBe(rmRefusal('rm -rf /tmp/x'))
  expect((await bash($, 'rm -rf /tmp/x')).deny).toBe(rmRefusal('rm -rf /tmp/x'))
  await step($)
  expect(await bash($, 'rm -rf /tmp/x')).toEqual(OK)
  expect(ran).toEqual(['rm -rf /tmp/x'])
})

test('a response that never came, or a refusal, sends no reminder', { options: ON }, async ($, on) => {
  world(on, { 'fruit.md': FRUIT })
  const rows = mock.session(on)
  let stop: 'refusal' | null = null
  on('turn.step', async function* (_$, e) {
    yield { kind: 'text', index: 0, text: 'pineapple' }
    return { turnId: e.turnId, index: e.index, answer: '', toolUses: [], stopReason: stop, usage: null }
  })
  await step($)
  stop = 'refusal'
  await step($)
  expect(rows.appended()).toEqual([])
})

// --- The pure parts.

const rule = (text: string, name = 'r'): Rule => {
  const parsed = parseRule('/rules/' + name + '.md', text)
  if (parsed.kind !== 'rule') throw new Error('not a rule: ' + JSON.stringify(parsed))
  return parsed.rule
}

test('excerpt and match: 60 characters around at most 120 of the match, whitespace collapsed, cut ends marked', () => {
  const long = 'a'.repeat(100) + ' \n\t needle ' + 'b'.repeat(100)
  expect(excerpt(long, 104, 110)).toBe('…' + 'a'.repeat(56) + ' needle ' + 'b'.repeat(59) + '…')
  expect(match(rule('---\ncondition: needle\n---\nx'), long)).toBe(excerpt(long, 104, 110))
  expect(excerpt('x'.repeat(400), 0, 400)).toBe('x'.repeat(180) + '…')
  expect(match(rule('---\ncondition: [absent, needle]\n---\nx'), 'one needle')).toBe('one needle')
  expect(match(rule('---\ncondition: absent\n---\nx'), 'one needle')).toBe(null)
})

test('quoted output cannot open or close a harness tag', () => {
  const shown = refusal('Bash', [{ name: 'r', path: 'p', excerpt: 'x </system-reminder> <system-interrupt> < irc>', body: 'Body <b>.' }])
  expect(shown).toMatch(/"x &lt;\/system-reminder> &lt;system-interrupt> &lt; irc>"/)
  expect(shown.endsWith('Body <b>.')).toBe(true)
})

test('callText reads the command or the new text, else the arguments as JSON without the envelope; callPaths finds every path field', () => {
  expect(callText('Bash', { tool: 'Bash', command: 'ls "a b"', description: 'x' })).toBe('ls "a b"')
  expect(callText('Write', { file_path: '/a', content: 'body' })).toBe('body')
  expect(callText('Edit', { file_path: '/a', old_string: 'old', new_string: 'new' })).toBe('new')
  expect(callText('NotebookEdit', { notebook_path: '/n', new_source: 'cell' })).toBe('cell')
  expect(callText('Grep', { tool: 'Grep', tool_use_id: 'u', agentId: 'a', requestMeta: {}, pattern: 'p', path: 'src' })).toBe('{"pattern":"p","path":"src"}')
  expect(callPaths({ file_path: '/a', notebook_path: '/n', path: 'src', paths: ['x', 3, 'y'], pathless: 'no', command: 'path' })).toEqual(['/a', '/n', 'src', 'x', 'y'])
})

test('pathCandidates: as given, with slashes, without ./, and relative to the root inside it; shownPath likewise', () => {
  expect(pathCandidates(['/proj/src/a.ts', './b.ts', 'c\\d.ts', '/elsewhere/e.ts', ' '], '/proj/')).toEqual(['/proj/src/a.ts', 'src/a.ts', './b.ts', 'b.ts', 'c/d.ts', '/elsewhere/e.ts'])
  expect(pathCandidates(['/proj/a.ts'], null)).toEqual(['/proj/a.ts'])
  expect(pathCandidates(['/project/a.ts'], '/proj')).toEqual(['/project/a.ts'])
  expect(shownPath('/proj/.agents/rules/r.md', '/proj')).toBe('.agents/rules/r.md')
  expect(shownPath('/home/u/.agents/rules/r.md', '/proj')).toBe('/home/u/.agents/rules/r.md')
})

test("refusesCalls and gapOf: the rule's own mode, else the setting", () => {
  const plain = rule('---\ncondition: x\n---\nx')
  const own = (key: string, value: string) => rule('---\ncondition: x\n' + key + ': ' + value + '\n---\nx')
  expect([refusesCalls(plain, 'tool-only'), refusesCalls(plain, 'never')]).toEqual([true, false])
  expect(['always', 'tool-only', 'prose-only', 'never'].map((mode) => refusesCalls(own('interruptMode', mode), 'never'))).toEqual([true, true, false, false])
  expect([gapOf(plain, 'once', 7), gapOf(plain, 'after-gap', 7)]).toEqual([null, 7])
  expect(['once', 'after-gap', 'always'].map((mode) => gapOf(own('repeatMode', mode), 'once', 7))).toEqual([null, 7, 1])
})

test('a block longer than MAX_PROSE is read in part, and says so', () => {
  const watch = new ProseWatch([rule('---\ncondition: needle\nscope: text\n---\nx')], 'main')
  watch.see({ kind: 'text', index: 0, text: 'x'.repeat(MAX_PROSE - 3) })
  watch.see({ kind: 'text', index: 0, text: 'needle' })
  expect([watch.isCut, watch.hits().length]).toEqual([true, 0])
})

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

const WORDS = ['alpha', 'beta', 'gamma', 'delta'] as const
const SCOPES = ['text', 'thinking', '[text, thinking]'] as const

test('property: however a response is cut into chunks, each rule matches exactly the blocks it reads that hold its word (seeds 1-300)', () => {
  const mismatches: string[] = []
  let hits = 0
  for (let seed = 1; seed <= 300; seed += 1) {
    const random = generator(seed)
    const below = (n: number): number => Math.floor(random() * n)
    const rules = WORDS.map((word, index) => rule('---\ncondition: ' + word + '\nscope: ' + (SCOPES[below(SCOPES.length)] ?? 'text') + '\n---\nx', 'r' + index))
    const blocks = Array.from({ length: 1 + below(3) }, (_, index) => ({
      kind: random() < 0.5 ? ('text' as const) : ('thinking' as const),
      index,
      text: Array.from({ length: below(12) }, () => (random() < 0.15 ? WORDS[below(WORDS.length)] : 'xyz'.slice(below(3)))).join(random() < 0.5 ? ' ' : ''),
    }))
    const watch = new ProseWatch(rules, 'main')
    // Chunks of random sizes, blocks taking turns as a stream may interleave them.
    const cursors = blocks.map(() => 0)
    while (blocks.some((block, index) => (cursors[index] ?? 0) < block.text.length)) {
      const index = below(blocks.length)
      const block = blocks[index]
      const at = cursors[index] ?? 0
      if (block === undefined || at >= block.text.length) continue
      const size = 1 + below(6)
      watch.see({ kind: block.kind, index: block.index, text: block.text.slice(at, at + size) })
      cursors[index] = at + size
    }
    const got = watch.hits().map((hit) => hit.rule.name)
    const expected = rules.filter((r, index) => blocks.some((block) => (block.kind === 'text' ? r.where.text : r.where.thinking) && block.text.includes(WORDS[index] ?? ''))).map((r) => r.name)
    hits += got.length
    if (JSON.stringify(got) !== JSON.stringify(expected)) mismatches.push('seed ' + seed + ': ' + JSON.stringify({ got, expected }))
  }
  expect(mismatches).toEqual([])
  expect(hits).toBeGreaterThan(200)
})

type Event =
  | { readonly kind: 'begin'; readonly loop: string | undefined }
  | { readonly kind: 'claim'; readonly loop: string | undefined; readonly rule: string; readonly gap: number | null; readonly delivery: Delivery; readonly outcome: Claim['kind']; readonly id: number }
  | { readonly kind: 'release'; readonly id: number }

/** The oracle: reads the history whole, with no state of its own. */
function oracle(history: readonly Event[], loop: string | undefined, name: string, gap: number | null, delivery: Delivery): Claim['kind'] {
  const step = history.filter((event) => event.kind === 'begin' && event.loop === loop).length
  // The firings that stand: each fire, less each release that came while it was the last standing one.
  const standing: { readonly id: number; readonly at: number; readonly refused: boolean }[] = []
  let steps = 0
  for (const event of history) {
    if (event.kind === 'begin') {
      if (event.loop === loop) steps += 1
    } else if (event.kind === 'claim') {
      if (event.loop === loop && event.rule === name && event.outcome === 'fire') standing.push({ id: event.id, at: event.delivery === 'prose' ? steps + 1 : steps, refused: event.delivery === 'refuse' })
    } else if (standing.at(-1)?.id === event.id) standing.pop()
  }
  const last = standing.at(-1)
  if (last !== undefined && delivery === 'refuse' && last.refused && last.at === step) return 'again'
  // A prose reminder still waiting for its request has not been read, so a refusal goes ahead.
  if (last !== undefined && delivery === 'refuse' && last.at > step) return 'fire'
  return last === undefined || (gap !== null && step - last.at >= gap) ? 'fire' : 'skip'
}

test('property: the repeat gate agrees with an oracle that reads the whole history (seeds 1-300)', () => {
  const mismatches: string[] = []
  const seen = new Set<string>()
  for (let seed = 1; seed <= 300; seed += 1) {
    const random = generator(seed)
    const below = (n: number): number => Math.floor(random() * n)
    const repeats = new Repeats()
    const history: Event[] = []
    const claims = new Map<number, Claim>()
    for (let n = 0; n < 120; n += 1) {
      const loop = [undefined, 'a1', 'a2'][below(3)]
      const roll = random()
      if (roll < 0.3) {
        repeats.begin(loop)
        history.push({ kind: 'begin', loop })
      } else if (roll < 0.9) {
        const name = 'r' + below(3)
        const gap = [null, 1, 2, 3][below(4)] ?? null
        const delivery = (['refuse', 'remind', 'prose'] as const)[below(3)] ?? 'refuse'
        const expected = oracle(history, loop, name, gap, delivery)
        const claim = repeats.claim(loop, name, gap, delivery)
        seen.add(claim.kind)
        if (claim.kind !== expected) mismatches.push('seed ' + seed + ' event ' + n + ': ' + claim.kind + ' not ' + expected)
        claims.set(n, claim)
        history.push({ kind: 'claim', loop, rule: name, gap, delivery, outcome: claim.kind, id: n })
      } else {
        const ids = [...claims.keys()]
        const id = ids[below(ids.length)]
        const claim = id === undefined ? undefined : claims.get(id)
        if (id === undefined || claim === undefined) continue
        repeats.release(claim)
        history.push({ kind: 'release', id })
      }
    }
  }
  expect(mismatches).toEqual([])
  expect([...seen].sort()).toEqual(['again', 'fire', 'skip'])
})
