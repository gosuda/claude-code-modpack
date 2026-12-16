import type { FsEntry, HttpResponse, On, SessionMessage } from 'claude-code'
import { expect, mock, test, type Engine, type MockClock } from 'claude-code/testing'
import { parseRule } from '../hooks/core/rules.lib'
import { MAX_BYTES } from '../hooks/core/rules'
import { CONVERSATION_MAX, draftPrompt, extractJson, ITEM_MAX, MAX_NAME, readDraft, renderConversation, ruleName } from '../hooks/features/omfg.lib'
import { utf8Length } from '../hooks/core/judge.lib'

const KEY = 'ts-omfg-key-0c4f2b19d7'
const P = '/proj/.agents/rules/'
const SESSION_MODEL = 'claude-sonnet-test'

const DRAFT = {
  name: 'No Unverified Test Claims!',
  description: 'Never claim tests pass\nwithout running them',
  condition: '(?i)tests? (pass|succeed)',
  question: 'Does the reply claim tests pass without showing they ran?',
  scope: 'text',
  body: 'Only report test results you observed.\r\nRun them, or say they did not run.',
}
const PATTERN_DRAFT = { name: 'ruby-no-eval', description: 'No eval in Ruby', condition: '\\beval\\(', scope: ['tool:write(*.rb)', 'tool:edit(*.rb)'], body: 'Never call eval.' }
const json = (value: unknown): string => JSON.stringify(value)

type World = {
  readonly prompts: string[]
  readonly models: string[]
  readonly questions: string[]
  readonly writes: { readonly path: string; readonly text: string; readonly ifVersion: number | undefined }[]
  readonly files: Map<string, string>
  readonly registered: unknown[]
  readonly clock: MockClock
}

/**
 * The engine beneath the pack: the model answers each draft request with the
 * next reply, the person each question with the next answer (null dismisses),
 * and the file system holds \`files\`, each at version 7.
 */
function world(
  on: On,
  replies: readonly string[],
  answers: readonly (string | null)[],
  files: Readonly<Record<string, string>> = {},
  rows: readonly SessionMessage[] = [],
  env: Readonly<Record<string, string>> = { HOME: '/home/u' },
): World {
  const seen: World = { prompts: [], models: [], questions: [], writes: [], files: new Map(Object.entries(files)), registered: [], clock: mock.clock(on, { now: 1_000 }) }
  mock.env(on, env)
  on('settings.read', () => ({ value: {} }))
  on('session.root', () => ({ value: '/proj' }))
  on('session.model', () => ({ value: SESSION_MODEL }))
  on('session.messages', () => ({ value: [...rows] }))
  on('session.start', ($$, e) => ({ cwd: e.cwd }))
  on('command.register', ($, e) => {
    seen.registered.push(e)
    return { value: { command: e.name } }
  })
  on('model.complete', ($$, e) => {
    seen.prompts.push(e.prompt)
    seen.models.push(e.model)
    const text = replies[seen.prompts.length - 1]
    const usage = { input_tokens: 1, output_tokens: 1, cache_read_input_tokens: 0, cache_creation_input_tokens: 0 }
    return { value: text === undefined ? { isAnswered: false, reason: 'api-error', status: 429, error: 'rate_limit', usage } : { isAnswered: true, text, usage } }
  })
  on('tool.call', { tool: 'AskUserQuestion' }, ($$, e) => {
    const question = e.questions[0]?.question ?? ''
    seen.questions.push(question)
    const answer = answers[seen.questions.length - 1]
    return answer === null || answer === undefined ? { deny: 'dismissed' } : { result: { questions: [], answers: { [question]: answer } } }
  })
  on('fs.write', ($$, e) => {
    seen.writes.push({ path: e.path, text: e.text, ifVersion: e.ifVersion })
    if (e.path.endsWith('linked.md')) return { deny: 'fs.write failed: ELOOP' }
    const isFree = e.ifVersion === undefined || (e.ifVersion === 0 ? !seen.files.has(e.path) : e.ifVersion === 7 && !e.path.endsWith('moving.md'))
    if (isFree) seen.files.set(e.path, e.text)
    return { value: { isSet: isFree, version: 7 } }
  })
  on('fs.list', ($$, e) => {
    const names = [...seen.files.keys()].filter((path) => path.slice(0, path.lastIndexOf('/')) === e.path)
    if (names.length === 0) return { deny: 'fs.list failed: ENOENT' }
    return { value: names.map((path): FsEntry => ({ name: path.slice(e.path.length + 1), kind: 'file', size: (seen.files.get(path) ?? '').length, mtimeMs: 1, isLink: false })) }
  })
  on('fs.read', ($$, e) => (seen.files.has(e.path) ? { value: seen.files.get(e.path) ?? '' } : { deny: 'fs.read failed: ENOENT' }))
  return seen
}

const omfg = async ($: Engine, args: string) =>
  await $.command.run({ command: 'omfg', args, origin: { kind: 'composer' }, presentation: { isFullscreen: false, columns: 140 } })
const modpack = async ($: Engine): Promise<string> =>
  (await $.command.run({ command: 'modpack', args: '', origin: { kind: 'composer' }, presentation: { isFullscreen: false, columns: 240 } })).text ?? ''
const start = ($: Engine) => $.session.start({ cwd: '/proj', surface: null, isInteractive: true })

test('off: session start registers no /omfg', async ($, on) => {
  const seen = world(on, [], [])
  await start($)
  expect(seen.registered.map((spec) => (typeof spec === 'object' && spec !== null && 'name' in spec ? spec.name : spec))).toEqual(['modpack'])
})

test('on: session start registers /omfg with its hint', { options: { omfg: true } }, async ($, on) => {
  const seen = world(on, [], [])
  await start($)
  expect(seen.registered).toContainEqual({ name: 'omfg', description: 'Turn a complaint about what Claude keeps doing into a rule file.', argumentHint: '<complaint>' })
})

test('with no complaint it says how to use it and asks no model', { options: { omfg: true } }, async ($, on) => {
  const seen = world(on, [], [])
  expect(await omfg($, '   ')).toEqual({ text: 'Usage: /omfg <complaint>. Say what Claude keeps doing wrong.', isTextDisplayOnly: true })
  expect(seen.prompts).toEqual([])
})

test('a draft is shown in the question as the file it writes; Save writes exactly that, only where no file stands', { options: { omfg: true } }, async ($, on) => {
  const seen = world(on, ['Here it is:\n\x60\x60\x60json\n' + json(DRAFT) + '\n\x60\x60\x60'], ['Save'])
  const result = await omfg($, 'stop claiming tests pass')
  const file = '---\ndescription: "Never claim tests pass without running them"\ncondition: ["(?i)tests? (pass|succeed)"]\nquestion: "Does the reply claim tests pass without showing they ran?"\nscope: ["text"]\n---\n\nOnly report test results you observed.\nRun them, or say they did not run.\n'
  expect(seen.questions).toEqual([file + '\n\nSave this rule as .agents/rules/no-unverified-test-claims.md? To change it, type the change under Other.'])
  expect(seen.writes).toEqual([{ path: P + 'no-unverified-test-claims.md', text: file, ifVersion: 0 }])
  expect(result).toEqual({ text: 'Saved rule no-unverified-test-claims to .agents/rules/no-unverified-test-claims.md. Judged rules is off, so it applies once you switch it on in /config.', isTextDisplayOnly: true })
  // The loader reads the file back as the rule shown.
  const loaded = parseRule(P + 'no-unverified-test-claims.md', file)
  expect(loaded.kind === 'rule' && loaded.rule.kind === 'judged' ? loaded.rule.question : loaded).toEqual(DRAFT.question)
  expect(seen.models).toEqual([SESSION_MODEL])
})

test('the prompt carries the complaint and the conversation, and passes the outbound gate', { options: { omfg: true, typesafe_key: KEY } }, async ($, on) => {
  const rows: SessionMessage[] = [
    { role: 'user', text: 'Run the tests.', toolUses: [] },
    { role: 'assistant', text: 'All tests pass, key ' + KEY, toolUses: [{ tool_use_id: 't1', tool: 'Write', input: { file_path: '/proj/a.rb', content: 'eval(x)' } }] },
    // The key starts 8 characters before the item's cut, so a cut before masking would send its first 8.
    { role: 'assistant', text: 'y'.repeat(ITEM_MAX - 20) + KEY, toolUses: [] },
  ]
  const seen = world(on, [json(PATTERN_DRAFT)], [null], {}, rows)
  await omfg($, 'stop it')
  const prompt = seen.prompts[0] ?? ''
  expect(prompt).toContain('<conversation>\n[user] Run the tests.\n\n[assistant] All tests pass, key ⟦SECRET:TYPESAFE_KEY:REDACTED⟧\n\n[assistant called Write] {"file_path":"/proj/a.rb","content":"eval(x)"}\n\n[assistant] yyy')
  expect(prompt).toContain('\nComplaint:\nstop it\n</omfg>')
  expect(prompt.includes(KEY.slice(0, 8))).toBe(false)
})

test('a draft that does not read as a rule goes back with its reason, up to three times', { options: { omfg: true } }, async ($, on) => {
  const lookahead = { ...PATTERN_DRAFT, condition: 'eval(?=\\()' }
  const seen = world(on, ['no json here', json(lookahead), json(PATTERN_DRAFT)], ['Save'])
  const result = await omfg($, 'no eval')
  expect(seen.prompts.length).toBe(3)
  expect(seen.prompts[1]).toContain('Failed attempts or requested amendments so far:\nAttempt 1 failed: invalid rule (the reply holds no JSON object).\nFailed candidate:\nno json here')
  expect(seen.prompts[2]).toContain('Attempt 2 failed: invalid rule (condition "eval(?=\\\\()" is not an RE2 pattern')
  expect(seen.prompts[2]).toContain('Latest candidate:\n' + json(lookahead))
  expect(result.text).toBe('Saved rule ruby-no-eval to .agents/rules/ruby-no-eval.md. Stream rules is off, so it applies once you switch it on in /config.')
})

test('three drafts that do not read as rules write nothing and ask nothing', { options: { omfg: true } }, async ($, on) => {
  const seen = world(on, ['{}', '{}', json({ ...PATTERN_DRAFT, scope: '!!' })], [])
  const result = await omfg($, 'no eval')
  expect(result.text).toMatch(/^\/omfg found no usable rule in 3 drafts, and wrote nothing\. The last one failed: scope "!!" is not text, thinking, tool/)
  expect([seen.questions, seen.writes]).toEqual([[], []])
})

test('Cancel, a dismissed question, an empty answer or -p write nothing; a dismissal shows the draft', { options: { omfg: true } }, async ($, on) => {
  const seen = world(on, [json(PATTERN_DRAFT), json(PATTERN_DRAFT), json(PATTERN_DRAFT)], ['Cancel', null, '  '])
  expect((await omfg($, 'a')).text).toBe('Not saved.')
  expect((await omfg($, 'b')).text).toMatch(/^No answer, so nothing was written\. The draft:\n\n---\ndescription: "No eval in Ruby"\n/)
  expect((await omfg($, 'c')).text).toMatch(/^No answer, so nothing was written\./)
  expect(seen.writes).toEqual([])
})

test('a change typed under Other drafts again with it, from the last draft', { options: { omfg: true, stream_rules: true } }, async ($, on) => {
  const narrower = { ...PATTERN_DRAFT, scope: 'tool:write(*.rb)' }
  const seen = world(on, [json(PATTERN_DRAFT), json(narrower)], ['only for writes', 'Save'])
  const result = await omfg($, 'no eval')
  expect(seen.prompts[1]).toContain('Failed attempts or requested amendments so far:\nUser requested this amendment before saving:\nonly for writes\n\nLatest candidate:\n---\ndescription: "No eval in Ruby"')
  expect(seen.writes.map((write) => write.text.includes('scope: ["tool:write(*.rb)"]'))).toEqual([true])
  // Stream rules is on, so no line says the rule waits.
  expect(result.text).toBe('Saved rule ruby-no-eval to .agents/rules/ruby-no-eval.md.')
})

test('an existing file is replaced only after a second question, and only at the version that question saw', { options: { omfg: true } }, async ($, on) => {
  const seen = world(on, [json(PATTERN_DRAFT), json(PATTERN_DRAFT)], ['Save', 'Overwrite', 'Save', 'Keep the old file'], { [P + 'ruby-no-eval.md']: 'old' })
  expect((await omfg($, 'a')).text).toMatch(/^Saved rule ruby-no-eval/)
  expect(seen.questions[1]).toBe('.agents/rules/ruby-no-eval.md already exists. Overwrite it?')
  expect(seen.writes.map((write) => write.ifVersion)).toEqual([0, 7])
  expect((await omfg($, 'b')).text).toBe('Not saved: .agents/rules/ruby-no-eval.md already exists and was kept.')
  expect(seen.writes.map((write) => write.ifVersion)).toEqual([0, 7, 0])
})

test('a file that changed while the person chose, or a write the file system refuses, is not saved, with a receipt', { options: { omfg: true } }, async ($, on) => {
  const moving = { ...PATTERN_DRAFT, name: 'moving' }
  const linked = { ...PATTERN_DRAFT, name: 'linked' }
  const seen = world(on, [json(moving), json(linked)], ['Save', 'Overwrite', 'Save'], { [P + 'moving.md']: 'old' })
  expect((await omfg($, 'a')).text).toBe('Not saved: .agents/rules/moving.md changed while you chose. Run /omfg again.')
  expect((await omfg($, 'b')).text).toMatch(/^Not saved: \.agents\/rules\/linked\.md could not be written \(.*ELOOP\)\.$/)
  expect(seen.files.get(P + 'moving.md')).toBe('old')
  expect(await modpack($)).toMatch(/\/omfg +on, fell back: a rule was not written: .*ELOOP/)
})

test('a model that gives no draft ends the run with its cause and a receipt', { options: { omfg: true } }, async ($, on) => {
  const seen = world(on, [], [])
  expect((await omfg($, 'a')).text).toBe('/omfg got no draft from ' + SESSION_MODEL + ': the model call failed (rate_limit, HTTP 429). Nothing was written.')
  expect(seen.questions).toEqual([])
  expect(await modpack($)).toMatch(/\/omfg +on, fell back: a draft failed: the model call failed \(rate_limit, HTTP 429\)/)
})

test("with the billing line off, the pack's model call agent drafts the rule in place of a direct model call", { options: { omfg: true } }, async ($, on) => {
  const seen = world(on, [json(DRAFT)], ['Save'], {}, [], { HOME: '/home/u', CLAUDE_CODE_ATTRIBUTION_HEADER: '0' })
  const spawns: string[] = []
  const types: { readonly name: string; readonly model: string | undefined }[] = []
  on('agent.register', ($$, e) => {
    types.push({ name: e.name, model: e.model })
    return { value: { agent: 'cc-modpack:' + e.name } }
  })
  on('agent.spawn', ($$, e) => {
    spawns.push(e.description)
    return { model: SESSION_MODEL, agentId: 'dropped-by-the-kit' }
  })
  on('agent.report', ($$, e) => ({ text: e.text }))
  await omfg($, 'stop claiming tests pass')
  // The kit drops a spawn's agentId and leaves its subagentType unset: tests/calls.test.ts follows a reply from its report.
  // The session's model is a full id, which only an agent type takes.
  expect(types).toEqual([{ name: 'model-call-1', model: SESSION_MODEL }])
  expect(spawns).toEqual(['/omfg: draft a rule'])
  expect(seen.prompts).toEqual([])
  const report = await $.agent.report({ agentId: 'call-1', subagentType: 'cc-modpack:model-call-1', provider: { plugin: 'cc-modpack@inline', tier: 'user' }, status: 'completed', text: json(DRAFT) })
  expect(report).toEqual({ consumed: "the pack reads its model call's reply itself" })
})

test('a rule dir under ~/ needs HOME', { options: { omfg: true, omfg_rule_dir: '~/rules' } }, async ($, on) => {
  world(on, [], [], {}, [], {})
  expect((await omfg($, 'a')).text).toBe('/omfg cannot write to ~/rules: HOME is not set.')
})

test('a saved rule is read at once: Judged rules asks it of the next reply', { options: { omfg: true, judged_rules: true, typesafe_key: KEY } }, async ($, on) => {
  const seen = world(on, [json({ ...DRAFT, condition: 'CLAIM' })], ['Save'], { [P + 'other.md']: '---\nquestion: "Other?"\n---\nOther.' })
  const asked: string[][] = []
  on('http.fetch', ($$, e) => {
    const body: unknown = JSON.parse(typeof e.init?.body === 'string' ? e.init.body : '{}')
    const questions = typeof body === 'object' && body !== null && 'questions' in body && typeof body.questions === 'object' && body.questions !== null ? body.questions : {}
    asked.push(Object.values(questions).map((question: unknown) => (typeof question === 'object' && question !== null && 'instructions' in question ? String(question.instructions) : '')))
    const reply: HttpResponse = { status: 200, ok: true, headers: {}, text: JSON.stringify({ answers: { q0: { type: 'noul', noul: 0.1 }, q1: { type: 'noul', noul: 0.1 } }, model: 'stub' }) }
    return { value: reply }
  })
  on('turn.complete', ($$, e) => ({ text: e.answer }))
  const reply = ($$: Engine) => $$.turn.complete({ answer: 'tests CLAIM', durationMs: 1, isAborted: false, turnId: 't', reason: 'answer' })
  await reply($)
  await seen.clock.settle()
  await omfg($, 'no claims')
  await reply($)
  await seen.clock.settle()
  expect(asked).toEqual([['Other?'], [DRAFT.question, 'Other?']])
})

// Pure parts.

test('extractJson takes a fenced object first, else the first balanced one, braces in strings included', () => {
  expect(extractJson('x \x60\x60\x60json\n{"a": "}"}\n\x60\x60\x60 y {"b": 1}')).toBe('{"a": "}"}')
  expect(extractJson('Sure: {"a": {"b": "\\"}"}} trailing')).toBe('{"a": {"b": "\\"}"}}')
  expect(extractJson('{"a": 1')).toBe(null)
  expect(extractJson('none')).toBe(null)
})

test('ruleName keeps lowercase letters, digits, - and _, and cuts at 64', () => {
  expect(ruleName(' No "Unverified" Claims! ')).toBe('no-unverified-claims')
  expect(ruleName('../../etc/passwd')).toBe('etc-passwd')
  expect(ruleName('***')).toBe('')
  const long = ruleName('a'.repeat(63) + '-b')
  expect([long, long.length]).toEqual(['a'.repeat(63), 63])
  expect(ruleName('x'.repeat(200)).length).toBe(MAX_NAME)
})

test('readDraft refuses each missing part with omp\'s reason, and repairs a condition escaped twice', () => {
  const reason = (draft: unknown): string => {
    const read = readDraft(json(draft), '/r')
    return read.kind === 'refused' ? read.reason : 'read: ' + read.name
  }
  expect(reason({ ...PATTERN_DRAFT, name: '!!' })).toBe('the name must hold a letter or a digit')
  expect(reason({ ...PATTERN_DRAFT, description: ' ' })).toBe('the draft needs a non-empty description')
  expect(reason({ ...PATTERN_DRAFT, condition: [] })).toBe('the draft needs a condition or a question')
  expect(reason({ ...PATTERN_DRAFT, condition: undefined, astCondition: 'eval($X)' })).toBe('the draft needs a condition or a question')
  expect(reason({ ...PATTERN_DRAFT, scope: [] })).toBe('the draft needs at least one scope')
  expect(reason({ ...PATTERN_DRAFT, body: '' })).toBe('the draft needs a non-empty body')
  expect(reason({ ...PATTERN_DRAFT, scope: 7 })).toBe('scope must be a string or an array of strings')
  expect(reason({ ...PATTERN_DRAFT, desc: 'Alias', description: undefined, cond: 'x', condition: undefined })).toBe('read: ruby-no-eval')
  expect(reason('[1]')).toBe('the reply holds no JSON object')
  const repaired = readDraft(json({ ...PATTERN_DRAFT, condition: '\\\\beval\\\\(' }), '/r')
  expect(repaired.kind === 'draft' ? repaired.text : repaired).toContain('condition: ["\\\\beval\\\\("]')
})

test('readDraft refuses a rule file larger than the loader reads', () => {
  const read = readDraft(json({ ...PATTERN_DRAFT, body: 'x'.repeat(MAX_BYTES) }), '/r')
  expect(read.kind === 'refused' ? read.reason : read).toBe('the rule file would be larger than 64 KiB')
})

test('renderConversation cuts each item and keeps the newest that fit', () => {
  const rows: SessionMessage[] = Array.from({ length: 30 }, (_, index) => ({ role: 'assistant', text: index + ':' + 'y'.repeat(ITEM_MAX + 10), toolUses: [] }))
  const text = renderConversation(rows, (item) => item)
  expect(text.length).toBeLessThanOrEqual(CONVERSATION_MAX)
  expect(text.endsWith(' [cut]')).toBe(true)
  expect(text.split('\n\n').at(-1)?.startsWith('[assistant] 29:')).toBe(true)
  expect(renderConversation([{ role: 'user', text: '  ', toolUses: [] }], (item) => item)).toBe('')
})

test('draftPrompt adds the feedback part only when there is feedback', () => {
  const base = { complaint: 'c', conversation: '', feedback: [], previous: null }
  expect(draftPrompt(base)).not.toContain('Failed attempts')
  expect(draftPrompt(base)).toContain('<conversation>\n(empty)\n</conversation>')
  expect(draftPrompt({ ...base, feedback: ['f1', 'f2'], previous: 'p' })).toContain('Failed attempts or requested amendments so far:\nf1\n\nf2\n\nLatest candidate:\np\n')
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

test('property: every draft readDraft accepts is a file the loader reads back as that rule, under a safe name (seeded)', () => {
  const rand = generator(0x0f6)
  const pick = <T>(items: readonly T[]): T | undefined => items[Math.floor(rand() * items.length)]
  const names = ['Ruby: no eval!', '../x', 'ok_name', '   ', 'Ünïcode', 'a/b\\c', 'x'.repeat(90), '"quoted"']
  const texts = ['plain', 'a "quote"', "it's", 'line\nbreak', 'tab\there', '# hash', '- dash', '[bracket]', 'key: value', '', 'é中\u{1f600}']
  const conditions = ['eval\\(', '\\\\beval', '(?i)tests? pass', 'a(?=b)', '[', '*.rb', 'TODO|FIXME']
  const scopes = ['text', 'tool', 'tool:write(*.rb)', 'thinking', 'edit(src/**)', 'sideways', 'tool:bash']
  let accepted = 0
  for (let run = 0; run < 400; run += 1) {
    const draft = {
      name: pick(names),
      description: pick(texts),
      ...(rand() < 0.7 ? { condition: rand() < 0.5 ? pick(conditions) : [pick(conditions), pick(conditions)] } : {}),
      ...(rand() < 0.5 ? { question: pick(texts) } : {}),
      scope: rand() < 0.5 ? pick(scopes) : [pick(scopes), pick(scopes)],
      body: pick(texts),
    }
    const read = readDraft(json(draft), '/proj/.agents/rules')
    if (read.kind === 'refused') {
      expect(read.reason.length).toBeGreaterThan(0)
      continue
    }
    accepted += 1
    expect(read.name).toMatch(/^[a-z0-9][a-z0-9_-]{0,63}$/)
    expect(utf8Length(read.text)).toBeLessThanOrEqual(MAX_BYTES)
    const loaded = parseRule('/proj/.agents/rules/' + read.name + '.md', read.text)
    expect(loaded.kind === 'rule' ? [loaded.rule.kind, loaded.rule.name] : loaded).toEqual([read.rule, read.name])
  }
  expect(accepted).toBeGreaterThan(40)
})
