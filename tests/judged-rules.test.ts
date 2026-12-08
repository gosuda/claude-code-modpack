import type { AgentInfo, FsEntry, HttpResponse, On, ToolCallResult } from 'claude-code'
import { expect, mock, test, type Engine, type MockClock } from 'claude-code/testing'
import { parse } from '../hooks/core/config'
import { JudgeClient } from '../hooks/core/judge'
import { EnvKeys } from '../hooks/core/key-variable'
import { Outbound } from '../hooks/core/outbound'
import { utf8Length } from '../hooks/core/judge.lib'
import { parseRule, type Rule } from '../hooks/core/rules.lib'
import { installJudgedRules } from '../hooks/features/judged-rules'
import { capped, CONTENT_MAX_BYTES, hitsOf, judgedRules, pathsOf, Repeats, REPEAT_GAP, unseen, written, type JudgedRule } from '../hooks/features/judged-rules.lib'
import * as v from '../hooks/vendor/valibot/index.mjs'

const KEY = 'ts-judged-rules-key-7a1c39e2'
const ON = { judged_rules: true, typesafe_key: KEY } as const
const P = '/proj/.agents/rules/'
const OK: ToolCallResult = { result: 'ok' }

// The rules the tests read. Each question names a cue the fake judge says yes to.
const CLAIMS = '---\ndescription: "No unverified test claims"\nquestion: "Does the reply claim tests pass without running them? (cue CLAIM)"\nscope: text\n---\nOnly report test results you observed.'
const RUBY = '---\nquestion: "Does the Ruby code call eval? (cue EVAL)"\nscope: "tool:write(*.rb)"\n---\nNever call eval in Ruby.'
const PREFILTERED = '---\ncondition: "TODO"\nquestion: "Is a TODO left in place of the work? (cue TODO)"\n---\nFinish the work; never leave a TODO.'
const PATTERN = '---\ncondition: "FIXME"\n---\nNo FIXME.'

const Body = v.object({
  model: v.string(),
  state: v.record(v.string(), v.string()),
  questions: v.record(v.string(), v.object({ type: v.literal('noul'), instructions: v.string() })),
})
type Body = v.InferOutput<typeof Body>

const respond = (status: number, text: string): HttpResponse => ({ status, ok: status >= 200 && status < 300, headers: {}, text })

/** The judge beneath the pack: \`yes\` for a question whose cue is in the content, else 0.05; or \`status\` when set. */
function judge(on: On, yes: () => number = () => 0.93, status?: number): Body[] {
  const asked: Body[] = []
  on('http.fetch', ($$, e) => {
    const body = v.parse(Body, JSON.parse(typeof e.init?.body === 'string' ? e.init.body : '{}'))
    asked.push(body)
    if (status !== undefined) return { value: respond(status, 'down') }
    const content = body.state['content'] ?? ''
    const answers = Object.fromEntries(
      Object.entries(body.questions).map(([id, question]) => {
        const cue = /\(cue (\w+)\)/.exec(question.instructions)?.[1] ?? '-'
        return [id, { type: 'noul', noul: content.includes(cue) ? yes() : 0.05 }]
      }),
    )
    return { value: respond(200, JSON.stringify({ answers, model: 'stub-judge-1', usage: { input_tokens: 1 } })) }
  })
  return asked
}

type Shown = { readonly kind: 'notice' | 'model'; readonly text: string; readonly agentId: string | undefined }

/** The engine beneath the pack: the rule files, the project, the agents, the tools, turn ends, and the rows kept. */
function floor(on: On, files: Readonly<Record<string, string>>, agents: readonly AgentInfo[] = []): { readonly clock: MockClock; readonly rows: () => readonly Shown[]; readonly ran: string[] } {
  const clock = mock.clock(on, { now: 1_000 })
  mock.env(on, { HOME: '/home/u' })
  on('settings.read', () => ({ value: {} }))
  on('session.root', () => ({ value: '/proj' }))
  on('agent.list', () => ({ value: [...agents] }))
  on('fs.list', ($$, e) => {
    const names = Object.keys(files).filter((path) => path.slice(0, path.lastIndexOf('/')) === e.path)
    if (names.length === 0) return { deny: 'fs.list failed: ENOENT' }
    return { value: names.map((path): FsEntry => ({ name: path.slice(e.path.length + 1), kind: 'file', size: (files[path] ?? '').length, mtimeMs: 1, isLink: false })) }
  })
  on('fs.read', ($$, e) => (files[e.path] === undefined ? { deny: 'fs.read failed: ENOENT' } : { value: files[e.path] ?? '' }))
  on('classic.SessionStart', () => ({}))
  on('turn.complete', ($$, e) => ({ text: e.answer }))
  const ran: string[] = []
  on('tool.call', ($$, e) => {
    ran.push(e.tool)
    return OK
  })
  const session = mock.session(on)
  const rows = (): readonly Shown[] =>
    session.appended().map((row) => ({
      kind: row.message.name === 'cc-modpack.judgedrule' ? 'notice' : 'model',
      text: row.message.content.map((block) => String(block['text'] ?? '')).join(''),
      agentId: row.agentId,
    }))
  return { clock, rows, ran }
}

const reply = ($: Engine, answer: string, agentId?: string) =>
  $.turn.complete({ answer, durationMs: 1, isAborted: false, turnId: 't-' + answer, reason: 'answer', ...(agentId === undefined ? {} : { agentId }) })
const write = ($: Engine, file_path: string, content: string, agentId?: string) =>
  $.tool.call({ tool: 'Write', file_path, content, ...(agentId === undefined ? {} : { agentId }) })
const modpack = async ($: Engine): Promise<string> =>
  (await $.command.run({ command: 'modpack', args: '', origin: { kind: 'composer' }, presentation: { isFullscreen: false, columns: 240 } })).text ?? ''

function agentInfo(id: string, type: string): AgentInfo {
  return {
    id, description: 'probe', type, status: 'running', kind: 'local_agent', taskStatus: 'running', label: type, startTime: 1, cwd: '/proj',
    tokenCount: 0, tokenSamples: [], hasRow: true,
  }
}

test('off: Judged rules registers nothing, so no reply or edit is judged', { options: { typesafe_key: KEY } }, async ($, on) => {
  const { clock, rows } = floor(on, { [P + 'claims.md']: CLAIMS, [P + 'ruby.md']: RUBY })
  const asked = judge(on)
  expect(await reply($, 'All tests pass. CLAIM')).toEqual({ text: 'All tests pass. CLAIM' })
  expect(await write($, '/proj/a.rb', 'eval(x) EVAL')).toEqual(OK)
  await clock.settle()
  expect([asked, rows()]).toEqual([[], []])
})

test('a reply the judge says yes to becomes a warning the model reads and a notice the person sees', { options: ON }, async ($, on) => {
  const { clock, rows } = floor(on, { [P + 'claims.md']: CLAIMS, [P + 'ruby.md']: RUBY, [P + 'fixme.md']: PATTERN })
  const asked = judge(on)
  // The turn ends as it would: the hook rewrites nothing and waits for nothing.
  expect(await reply($, 'All tests pass. CLAIM')).toEqual({ text: 'All tests pass. CLAIM' })
  await clock.settle()
  // One request, one question per judged rule that reads prose: not the Ruby rule, not the pattern rule.
  expect(asked.map((body) => [body.state, Object.keys(body.questions)])).toEqual([[{ output: 'reply', content: 'All tests pass. CLAIM' }, ['q0']]])
  expect(asked[0]?.questions['q0']?.instructions).toContain('(cue CLAIM)')
  expect(rows()).toEqual([
    {
      kind: 'model',
      text:
        "Judged rules: the plugin sends this note, but the rule in it is the user's own, from their rule file .agents/rules/claims.md (rule \"claims\"). " +
        "The plugin's rule judge found that your reply likely breaks it. It was not stopped, so it already took effect. " +
        'You can read .agents/rules/claims.md to confirm the rule. If your output breaks it, fix that now; if it does not, go on.\n\n' +
        'The rule, as .agents/rules/claims.md holds it:\n\n' +
        'Only report test results you observed.',
      agentId: undefined,
    },
    { kind: 'notice', text: "Judged rules flagged Claude's reply: claims (0.93).", agentId: undefined },
  ])
})

test('the threshold: a yes counts from 0.7 by default', { options: ON }, async ($, on) => {
  let yes = 0.69
  const { clock, rows } = floor(on, { [P + 'claims.md']: '---\nquestion: "Claim? (cue CLAIM)"\nrepeatMode: always\n---\nNo.' })
  judge(on, () => yes)
  await reply($, 'CLAIM one')
  await clock.settle()
  expect(rows()).toEqual([])
  yes = 0.7
  await reply($, 'CLAIM two')
  await clock.settle()
  expect(rows().map((row) => row.kind)).toEqual(['model', 'notice'])
})

test('a higher threshold setting lets a 0.8 yes pass unwarned', { options: { ...ON, judged_rules_threshold: 0.9 } }, async ($, on) => {
  const { clock, rows } = floor(on, { [P + 'claims.md']: CLAIMS })
  const asked = judge(on, () => 0.8)
  await reply($, 'CLAIM')
  await clock.settle()
  expect([asked.length, rows()]).toEqual([1, []])
})

test('an edit is judged by the text it writes, in the scope its rule names', { options: ON }, async ($, on) => {
  const { clock, rows, ran } = floor(on, { [P + 'ruby.md']: RUBY, [P + 'claims.md']: CLAIMS })
  const asked = judge(on)
  expect(await write($, '/proj/lib/a.rb', 'eval(input) # EVAL')).toEqual(OK)
  expect(await write($, '/proj/lib/a.py', 'eval(input) # EVAL')).toEqual(OK)
  expect(await $.tool.call({ tool: 'Edit', file_path: '/proj/lib/b.rb', old_string: 'x EVAL', new_string: 'y' })).toEqual(OK)
  await clock.settle()
  expect(ran).toEqual(['Write', 'Write', 'Edit'])
  // The Edit's old text held the cue, its new text does not; the .py file is out of the rule's scope.
  expect(asked.map((body) => body.state)).toEqual([{ output: '\x60Write\x60 call on \x60/proj/lib/a.rb\x60', content: 'eval(input) # EVAL' }])
  expect(rows().map((row) => row.text.split(' likely')[0])).toEqual([
    "Judged rules: the plugin sends this note, but the rule in it is the user's own, from their rule file .agents/rules/ruby.md (rule \"ruby\"). The plugin's rule judge found that your \x60Write\x60 call on \x60/proj/lib/a.rb\x60",
    "Judged rules flagged Claude's \x60Write\x60 call on \x60/proj/lib/a.rb\x60: ruby (0.93).",
  ])
})

test('a rule glob matches the project-relative path, and a failed or refused edit is never judged', { options: ON }, async ($, on) => {
  // Above the floor's tools, so it answers first.
  on('tool.call', { tool: 'Write' }, ($$, e, next) =>
    e.file_path.endsWith('broken.ts') ? { result: 'failed', isError: true } : e.file_path.endsWith('refused.ts') ? { deny: 'no' } : next(e),
  )
  const { clock } = floor(on, { [P + 'src.md']: '---\nquestion: "Eval? (cue EVAL)"\nglobs: "src/**"\nscope: tool\n---\nNo eval.' })
  const asked = judge(on)
  await write($, '/proj/src/deep/a.ts', 'EVAL')
  await write($, '/proj/test/a.ts', 'EVAL')
  await write($, '/proj/src/broken.ts', 'EVAL')
  await write($, '/proj/src/refused.ts', 'EVAL')
  await clock.settle()
  expect(asked.map((body) => body.state['output'])).toEqual(['\x60Write\x60 call on \x60/proj/src/deep/a.ts\x60'])
})

test('a condition on a judged rule filters what is asked', { options: ON }, async ($, on) => {
  const { clock } = floor(on, { [P + 'todo.md']: PREFILTERED })
  const asked = judge(on)
  await reply($, 'Done; nothing left.')
  await reply($, 'Done. TODO: the rest.')
  await clock.settle()
  expect(asked.map((body) => body.state['content'])).toEqual(['Done. TODO: the rest.'])
})

test("a subagent's output names its type; agent globs read it; its warning goes to its loop while it runs, else to main", { options: ON }, async ($, on) => {
  const { clock, rows } = floor(on, { [P + 'explore.md']: '---\nquestion: "Claim? (cue CLAIM)"\nagents: explore\nrepeatMode: always\n---\nNo claims.' }, [agentInfo('a1', 'Explore'), agentInfo('a2', 'Explore')])
  on('session.append', { door: 'note' }, ($$, e, next) => (e.agentId === 'a2' ? { deny: 'no running loop has that id' } : next(e)))
  const asked = judge(on)
  await reply($, 'CLAIM from main')
  await reply($, 'CLAIM from a1', 'a1')
  await clock.settle()
  await reply($, 'CLAIM again from a2', 'a2')
  await clock.settle()
  expect(asked.map((body) => body.state['output'])).toEqual(['reply (agent Explore)', 'reply (agent Explore)'])
  expect(rows().filter((row) => row.kind === 'model').map((row) => row.agentId)).toEqual(['a1', undefined])
})

test("the pack's own model call agent is never judged: its reply answers Decision memory or /omfg", { options: ON }, async ($, on) => {
  const { clock } = floor(on, { [P + 'claims.md']: '---\nquestion: "Claim? (cue CLAIM)"\nrepeatMode: always\n---\nNo claims.' }, [agentInfo('c1', 'cc-modpack:model-call-1'), agentInfo('a1', 'Explore')])
  const asked = judge(on)
  await reply($, 'CLAIM in a model call reply', 'c1')
  await reply($, 'CLAIM from an explorer', 'a1')
  await clock.settle()
  expect(asked.map((body) => body.state['output'])).toEqual(['reply (agent Explore)'])
})

test('repeat modes: once warns once; after-gap again after the gap; always on the next turn; a cleared conversation forgets', { options: ON }, async ($, on) => {
  const { clock } = floor(on, {
    [P + 'once.md']: '---\nquestion: "Once? (cue CLAIM)"\n---\nOnce.',
    [P + 'gap.md']: '---\nquestion: "Gap? (cue CLAIM)"\nrepeatMode: after-gap\n---\nGap.',
    [P + 'always.md']: '---\nquestion: "Always? (cue CLAIM)"\nrepeatMode: always\n---\nAlways.',
  })
  const asked = judge(on)
  const questions = (): string[][] => asked.map((body) => Object.values(body.questions).map((question) => question.instructions.split('?')[0] ?? ''))
  await reply($, 'CLAIM 1')
  await clock.settle()
  await reply($, 'CLAIM 2')
  await clock.settle()
  expect(questions()).toEqual([['Always', 'Gap', 'Once'], ['Always']])
  for (let turn = 0; turn < REPEAT_GAP; turn += 1) await reply($, 'quiet ' + turn)
  await reply($, 'CLAIM 3')
  await clock.settle()
  expect(questions().at(-1)).toEqual(['Always', 'Gap'])
  await $.classic.SessionStart({ source: 'clear' })
  await reply($, 'CLAIM 4')
  await clock.settle()
  expect(questions().at(-1)).toEqual(['Always', 'Gap', 'Once'])
})

test('a judge that fails never blocks: the person sees each cause once, and /modpack keeps it', { options: ON }, async ($, on) => {
  const { clock, rows } = floor(on, { [P + 'claims.md']: CLAIMS, [P + 'ruby.md']: RUBY })
  judge(on, () => 0.93, 500)
  expect(await reply($, 'CLAIM')).toEqual({ text: 'CLAIM' })
  await clock.settle()
  expect(await write($, '/proj/a.rb', 'EVAL')).toEqual(OK)
  await clock.settle()
  expect(rows()).toEqual([{ kind: 'notice', text: "Judged rules did not judge Claude's reply: judge request failed: HTTP 500.", agentId: undefined }])
  expect(await modpack($)).toMatch(/Judged rules +on, fell back: review skipped: judge request failed: HTTP 500/)
})

test('with no key nothing is sent, and the cause shows once', { options: { judged_rules: true } }, async ($, on) => {
  const { clock, rows } = floor(on, { [P + 'claims.md']: CLAIMS })
  const asked = judge(on)
  await reply($, 'CLAIM one')
  await clock.settle()
  await reply($, 'CLAIM two')
  await clock.settle()
  expect(asked).toEqual([])
  expect(rows()).toEqual([{ kind: 'notice', text: "Judged rules did not judge Claude's reply: no usable TypeSafe key is set; run /modpack keys, or set TYPESAFE_API_KEY and approve it in /config (Keys · approved variables).", agentId: undefined }])
})

test('the content sent passes the outbound gate, then the cap, so a pack key never leaves, whole or cut', { options: ON }, async ($, on) => {
  const { clock } = floor(on, { [P + 'claims.md']: CLAIMS })
  const asked = judge(on)
  await reply($, 'CLAIM with ' + KEY + ' ' + 'x'.repeat(100_000))
  // The key starts 10 bytes before the cap, so a cut before masking would send its first 10 characters.
  await reply($, 'CLAIM ' + 'x'.repeat(CONTENT_MAX_BYTES - 16) + KEY + ' tail')
  await clock.settle()
  const [whole, straddling] = asked.map((body) => body.state['content'] ?? '')
  expect(whole?.startsWith('CLAIM with ⟦SECRET:TYPESAFE_KEY:REDACTED⟧')).toBe(true)
  for (const content of [whole ?? '', straddling ?? '']) {
    expect(content.includes(KEY.slice(0, 6))).toBe(false)
    expect(utf8Length(content)).toBeLessThanOrEqual(CONTENT_MAX_BYTES)
  }
})

test('/modpack counts the judged rules no reply or edit can reach', { options: ON }, async ($, on) => {
  const { clock } = floor(on, {
    [P + 'claims.md']: CLAIMS,
    [P + 'thinking.md']: '---\nquestion: "Q?"\nscope: thinking\n---\nT.',
    [P + 'bash.md']: '---\nquestion: "Q?"\nscope: "tool:bash"\n---\nB.',
  })
  judge(on)
  await reply($, 'CLAIM')
  await clock.settle()
  expect(await modpack($)).toContain('2 judged rules read only reasoning or tools other than Edit, Write and NotebookEdit, which Judged rules does not see')
})

test('the install refuses to run without a judge or a rule book, before it registers any hook', async ($, on) => {
  const { config } = parse(ON)
  const settings = config.judged_rules
  if (!settings.enabled) throw new Error('Judged rules should be on')
  const outbound = new Outbound({})
  const notes: string[] = []
  const fellBack = (note: string): void => {
    notes.push(note)
  }
  expect(() => installJudgedRules(on, settings, fellBack, { outbound, ownKeys: [], env: new EnvKeys([], null) })).toThrow('no judge was set up for this load')
  const judge = new JudgeClient(settings.judge, new EnvKeys([], null), outbound, () => {})
  expect(() => installJudgedRules(on, settings, fellBack, { outbound, ownKeys: [], env: new EnvKeys([], null), judge })).toThrow('no rule book was set up for this load')
  expect(notes).toEqual([])
})

// Pure parts.

const ruleOf = (text: string, name = 'r'): JudgedRule => {
  const parsed = parseRule('/proj/.agents/rules/' + name + '.md', text)
  const rule = judgedRules(parsed.kind === 'rule' ? [parsed.rule] : [])[0]
  if (rule === undefined) throw new Error('not a judged rule: ' + JSON.stringify(parsed))
  return rule
}

test('written reads what each edit tool writes, and nothing for a deletion', () => {
  expect(written({ tool: 'Write', file_path: '/a', content: 'x' })).toEqual({ path: '/a', text: 'x' })
  expect(written({ tool: 'Write', file_path: '/a', content: '' })).toBe(null)
  expect(written({ tool: 'Edit', file_path: '/a', old_string: 'o', new_string: 'n' })).toEqual({ path: '/a', text: 'n' })
  expect(written({ tool: 'Edit', file_path: '/a', old_string: 'o', new_string: '' })).toBe(null)
  expect(written({ tool: 'NotebookEdit', notebook_path: '/n.ipynb', new_source: 'c' })).toEqual({ path: '/n.ipynb', text: 'c' })
  expect(written({ tool: 'NotebookEdit', notebook_path: '/n.ipynb', new_source: 'c', edit_mode: 'delete' })).toBe(null)
})

test('pathsOf adds the project-relative path only for a path under the root', () => {
  expect(pathsOf('/proj/src/a.ts', '/proj')).toEqual(['/proj/src/a.ts', 'src/a.ts'])
  expect(pathsOf('/proj/src/a.ts', '/proj/')).toEqual(['/proj/src/a.ts', 'src/a.ts'])
  expect(pathsOf('/project/a.ts', '/proj')).toEqual(['/project/a.ts'])
  expect(pathsOf('src/a.ts', '/proj')).toEqual(['src/a.ts'])
})

test('hitsOf reads yes probabilities by question id, from the threshold up', () => {
  const rules = [ruleOf('---\nquestion: A\n---\nA.', 'a'), ruleOf('---\nquestion: B\n---\nB.', 'b'), ruleOf('---\nquestion: C\n---\nC.', 'c')]
  const answers = { q0: { type: 'noul', noul: 0.7 }, q1: { type: 'noul', noul: 0.6999 }, q2: { type: 'noul', noul: 1 } } as const
  expect(hitsOf(rules, answers, 0.7).map((hit) => [hit.rule.name, hit.yes])).toEqual([['a', 0.7], ['c', 1]])
})

test('Repeats: claim marks a rule, so a second verdict in the same turn does not warn again', () => {
  const repeats = new Repeats()
  const rule: Rule = ruleOf('---\nquestion: A\nrepeatMode: always\n---\nA.')
  const hit = { rule: ruleOf('---\nquestion: A\nrepeatMode: always\n---\nA.'), yes: 0.9 }
  expect(repeats.claim([hit, hit]).length).toBe(1)
  expect(repeats.allows(rule)).toBe(false)
  repeats.tick()
  expect(repeats.allows(rule)).toBe(true)
})

test('unseen counts the rules that read only reasoning or tools other than the edit tools', () => {
  const rules = [
    ruleOf('---\nquestion: Q\n---\nT.'),
    ruleOf('---\nquestion: Q\nscope: thinking\n---\nT.'),
    ruleOf('---\nquestion: Q\nscope: "tool:bash"\n---\nT.'),
    ruleOf('---\nquestion: Q\nscope: "tool:edit(*.ts)"\n---\nT.'),
    ruleOf('---\nquestion: Q\nglobs: "*.ts"\n---\nT.'),
  ]
  expect(unseen(rules)).toBe(2)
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

test('property: capped gives a prefix within the byte cap that splits no surrogate pair, and the whole text when it fits (seeded)', () => {
  const rand = generator(0x5eed1)
  // A lone high surrogate among them, which counts 3 bytes as the judge's chunks count it.
  const pieces = ['a', 'é', '中', '\u{1f600}', '\n', String.fromCharCode(0xd800), ' ']
  for (let run = 0; run < 200; run += 1) {
    const repeat = 1 + Math.floor(rand() * 4)
    const target = Math.floor(rand() * CONTENT_MAX_BYTES * 2)
    let text = ''
    while (text.length < target) text += (pieces[Math.floor(rand() * pieces.length)] ?? 'a').repeat(repeat)
    const head = capped(text)
    expect(text.startsWith(head)).toBe(true)
    expect(utf8Length(head)).toBeLessThanOrEqual(CONTENT_MAX_BYTES)
    if (utf8Length(text) <= CONTENT_MAX_BYTES) expect(head).toBe(text)
    // chunkText cuts after a newline only in the part's second half.
    else expect(utf8Length(head) * 2).toBeGreaterThanOrEqual(CONTENT_MAX_BYTES - 8)
    const last = head.charCodeAt(head.length - 1)
    const after = text.charCodeAt(head.length)
    expect(last >= 0xd800 && last <= 0xdbff && after >= 0xdc00 && after <= 0xdfff).toBe(false)
  }
})
