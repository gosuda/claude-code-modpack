import type { HttpResponse, On } from 'claude-code'
import { expect, mock, test, type Engine } from 'claude-code/testing'
import type { ReviewResult } from '../hooks/core/judge'
import { buildQuestions } from '../hooks/core/judge.lib'
import { STOP_ADVICE } from '../hooks/features/stop-gate.lib'
import { outcomeOf, readStop, renderTranscript, skipOf } from '../hooks/features/stop-gate.lib'
import * as v from '../hooks/vendor/valibot/index.mjs'

const KEY = 'ts-stop-gate-key-5e1d0c77'
const ON = { stop_gate: true, typesafe_key: KEY } as const
const DONE = 'Done: the parser handles empty input.'
const BENEATH = { additionalContext: ['beneath'] }

const SentBody = v.object({
  model: v.string(),
  state: v.record(v.string(), v.string()),
  questions: v.record(v.string(), v.looseObject({ type: v.picklist(['noul', 'score']) })),
})
type Body = v.InferOutput<typeof SentBody>

/** What reached the world beneath the pack: judge requests, toasts, and Stop events the pack let through. */
type World = { readonly requests: { readonly url: string; readonly body: Body }[]; readonly toasts: string[]; beneath: number }

const respond = (status: number, text: string): HttpResponse => ({ status, ok: status >= 200 && status < 300, headers: {}, text })

/** A System One answer that scores every dimension clean, but correctness at `defect`. */
function judged(body: Body, defect: number): HttpResponse {
  const answers: Record<string, unknown> = {}
  for (const id of Object.keys(body.questions)) {
    const worst = id === 'correctness' ? defect : 0.05
    answers[id] = { type: 'score', probabilities: { '0': worst, '1': 0.05, '2': Math.max(0, 0.95 - worst) } }
  }
  return respond(200, JSON.stringify({ answers, model: 'stub-judge-1', usage: { input_tokens: 1 } }))
}

/**
 * The world beneath the pack. The judge answers each request with `answer`
 * (a FAIL-level defect by default); a Stop event that reaches the bottom
 * answers BENEATH, so a test sees whether the pack let it through.
 */
function world(on: On, answer: (body: Body) => HttpResponse | { readonly deny: string } = (body) => judged(body, 0.95)): World {
  const seen: World = { requests: [], toasts: [], beneath: 0 }
  mock.clock(on, { now: 1_000 })
  // What /modpack reads.
  mock.env(on, {})
  on('settings.read', () => ({ value: {} }))
  on('http.fetch', ($$, e) => {
    const body = v.parse(SentBody, JSON.parse(typeof e.init?.body === 'string' ? e.init.body : '{}'))
    seen.requests.push({ url: e.url, body })
    const answered = answer(body)
    return 'deny' in answered ? answered : { value: answered }
  })
  on('ui.toast', ($$, e) => {
    seen.toasts.push(e.text)
    return { value: undefined }
  })
  on('classic.Stop', () => {
    seen.beneath += 1
    return BENEATH
  })
  return seen
}

const stop = ($: Engine, text: string | undefined, isActive = false) =>
  $.classic.Stop(text === undefined ? { stop_hook_active: isActive } : { stop_hook_active: isActive, last_assistant_message: text })

const modpack = async ($: Engine): Promise<string> =>
  (await $.command.run({ command: 'modpack', args: '', origin: { kind: 'composer' }, presentation: { isFullscreen: false, columns: 140 } })).text ?? ''

const BLOCK =
  'Stop gate review ERROR @0.95:\n' +
  '- correctness: material defect (P(defect)=0.95) It contains a defect that produces a wrong result, a crash, data loss, or a security hole on a realistic input, or it hides a failure behind a swallowed error or a silent fallback.\n' +
  'Judged by stub-judge-1.\n' +
  STOP_ADVICE

test('off: the Stop gate registers nothing, so a stop settles with no review', { options: { typesafe_key: KEY } }, async ($, on) => {
  const seen = world(on)
  expect(await stop($, DONE)).toEqual(BENEATH)
  expect([seen.requests.length, seen.toasts, seen.beneath]).toEqual([0, [], 1])
})

test('a FAIL blocks once with the scorecard, and the re-stop settles unreviewed', { options: ON }, async ($, on) => {
  const seen = world(on)
  expect(await stop($, DONE)).toEqual({ block: BLOCK })
  expect(seen.beneath).toBe(0)
  expect(seen.requests.length).toBe(1)
  const [request] = seen.requests
  expect(request?.url).toBe('https://api.typesafe.ai/v1/systemone')
  expect(request?.body.state).toEqual({ subject: DONE })
  expect(request?.body.questions).toEqual(buildQuestions('stop', '', true))
  expect(seen.toasts).toEqual(['cc-modpack: Stop gate review ERROR @0.95. Claude goes on with the scorecard.'])

  // Claude went on and stopped again: the engine marks the stop chain active.
  expect(await stop($, DONE, true)).toEqual(BENEATH)
  expect([seen.requests.length, seen.toasts.length, seen.beneath]).toEqual([1, 1, 1])
})

test('the gate blocks from a defect probability of 0.9; below it the stop settles with the verdict in a toast', { options: ON }, async ($, on) => {
  let defect = 0.9
  const seen = world(on, (body) => judged(body, defect))
  expect(await stop($, DONE)).toEqual({ block: expect.stringContaining('(P(defect)=0.90)') })
  // 0.89 FAILs a write or a plan review (FAIL_AT 0.7), but a stop only at BLOCK_AT.
  defect = 0.89
  expect(await stop($, DONE)).toEqual(BENEATH)
  defect = 0.05
  expect(await stop($, DONE)).toEqual(BENEATH)
  expect(seen.toasts).toEqual([
    'cc-modpack: Stop gate review ERROR @0.90. Claude goes on with the scorecard.',
    'cc-modpack: Stop gate review WARN @0.89.',
    'cc-modpack: Stop gate review PASS @0.05.',
  ])
  expect([seen.requests.length, seen.beneath]).toEqual([3, 2])
})

test('with no key the review is skipped with a notice, nothing blocks, and /modpack shows it', { options: { stop_gate: true } }, async ($, on) => {
  const seen = world(on)
  expect(await stop($, DONE)).toEqual(BENEATH)
  expect([seen.requests.length, seen.beneath]).toEqual([0, 1])
  expect(seen.toasts).toEqual(['cc-modpack: Stop gate review skipped: no usable TypeSafe key is set; run /modpack keys, or set TYPESAFE_API_KEY and approve it in /config (Keys · approved variables).'])
  expect(await modpack($)).toMatch(/Stop gate +on, fell back: review skipped: no usable TypeSafe key is set; run \/modpack keys, or set TYPESAFE_API_KEY and approve it in \/config \(Keys · approved variables\)\n/)
})

test('a judge failure never blocks: an HTTP error, a refused fetch or a malformed answer each skip with a notice', { options: ON }, async ($, on) => {
  // A 500 and a refused fetch are each sent twice: a transient failure is sent once more.
  const refused = { deny: 'web fetch refused by policy' }
  const answers: (HttpResponse | { readonly deny: string })[] = [respond(500, 'down'), respond(500, 'down'), refused, refused, respond(200, '{"answers":{}}')]
  const seen = world(on, () => answers[seen.requests.length - 1] ?? respond(500, 'none left'))
  for (let n = 0; n < 3; n += 1) expect(await stop($, DONE)).toEqual(BENEATH)
  expect(seen.toasts).toEqual([
    'cc-modpack: Stop gate review skipped: judge request failed: HTTP 500.',
    // The engine's rejection message, so an organization's fetch policy stays visible.
    'cc-modpack: Stop gate review skipped: judge request failed: cc-modpack: $.http.fetch: web fetch refused by policy.',
    'cc-modpack: Stop gate review skipped: judge answer was malformed.',
  ])
  expect([seen.requests.length, seen.beneath]).toEqual([5, 3])
  const text = await modpack($)
  expect(text).toMatch(/Stop gate +on, fell back: review skipped: judge request failed: HTTP 500/)
  expect(text).toContain('review skipped: judge answer was malformed')
})

test('a stop whose last message has no text reviews the session rows; it never reads the payload path', { options: ON }, async ($, on) => {
  const seen = world(on, (body) => judged(body, 0.05))
  const reads: string[] = []
  on('fs.read', ($$, e) => {
    reads.push(e.path)
    return { deny: 'no reads here' }
  })
  on('session.messages', () => ({
    value: [
      { role: 'user', text: 'Fix the parser.', toolUses: [] },
      { role: 'assistant', text: '  ', toolUses: [] },
      { role: 'assistant', text: DONE, toolUses: [] },
    ],
  }))
  expect(await $.classic.Stop({ stop_hook_active: false, last_assistant_message: '', transcript_path: '/etc/passwd' })).toEqual(BENEATH)
  expect(await stop($, undefined)).toEqual(BENEATH)
  expect(seen.requests.map((request) => request.body.state)).toEqual([
    { subject: '[user] Fix the parser.\n\n[assistant] ' + DONE },
    { subject: '[user] Fix the parser.\n\n[assistant] ' + DONE },
  ])
  expect(reads).toEqual([])
})

test('a stop with nothing to review settles silently', { options: ON }, async ($, on) => {
  const seen = world(on)
  on('session.messages', () => ({ value: [{ role: 'assistant', text: '', toolUses: [] }] }))
  expect(await stop($, ' \n ')).toEqual(BENEATH)
  expect([seen.requests.length, seen.toasts, seen.beneath]).toEqual([0, [], 1])
})

test('the text sent passes the outbound gate, so a pack key in the message never leaves in the body', { options: ON }, async ($, on) => {
  const seen = world(on, (body) => judged(body, 0.05))
  expect(await stop($, 'Set the key to ' + KEY + ' and done.')).toEqual(BENEATH)
  const subject = seen.requests[0]?.body.state['subject'] ?? ''
  expect(subject.startsWith('Set the key to ')).toBe(true)
  expect(subject.includes(KEY)).toBe(false)
})

test('a gate that fails lets the stop settle, shows a notice and leaves a receipt', { options: ON }, async ($, on) => {
  const seen = world(on)
  on('session.messages', () => ({ deny: 'rows unavailable' }))
  expect(await stop($, '')).toEqual(BENEATH)
  expect(seen.requests.length).toBe(0)
  expect(seen.toasts).toEqual([expect.stringMatching(/^cc-modpack: Stop gate review skipped: the Stop gate failed: .*rows unavailable.*\.$/)])
  expect(await modpack($)).toMatch(/Stop gate +on, fell back: review skipped: the Stop gate failed: /)
})

test(
  'an interrupt ends the wait for a judge that never answers: the stop settles with a notice and a receipt, not at the 90 s deadline',
  {
    options: ON,
    // A hook above the pack's that settles first, as an interrupt does: the pack's next.signal aborts.
    plugins: [
      {
        name: 'above',
        tier: 'prepend',
        register(on) {
          on('classic.Stop', async ($, e, next) => {
            void next(e).catch(() => undefined)
            await $.clock.sleep(1_000)
            return { additionalContext: ['above settled first'] }
          })
        },
      },
    ],
  },
  async ($, on) => {
    const toasts: string[] = []
    const sent: string[] = []
    const clock = mock.clock(on, { now: 1_000 })
    mock.env(on, {})
    on('settings.read', () => ({ value: {} }))
    on('ui.toast', ($$, e) => {
      toasts.push(e.text)
      return { value: undefined }
    })
    on('http.fetch', ($$, e) => {
      sent.push(e.url)
      return new Promise<never>(() => {})
    })
    on('classic.Stop', () => BENEATH)
    const stopped = stop($, DONE)
    // The pack's hook sends the review and waits for it.
    await clock.settle()
    expect(toasts).toEqual([])
    // The hook above settles first, so the pack's next.signal aborts.
    await clock.advance(1_000)
    expect(await stopped).toEqual({ additionalContext: ['above settled first'] })
    await clock.settle()
    expect(sent).toEqual(['https://api.typesafe.ai/v1/systemone'])
    expect(toasts).toEqual(['cc-modpack: Stop gate review skipped: the stop was interrupted.'])
    expect(await modpack($)).toMatch(/Stop gate +on, fell back: review skipped: the stop was interrupted\n/)
  },
)

test('readStop: an active stop chain settles; text is reviewed; no text falls back; any other shape is malformed', () => {
  expect(readStop({ stop_hook_active: true, last_assistant_message: DONE })).toEqual({ kind: 'settle' })
  expect(readStop({ stop_hook_active: false, last_assistant_message: DONE, background_tasks: [] })).toEqual({ kind: 'review', text: DONE })
  expect(readStop({ stop_hook_active: false, last_assistant_message: ' \n' })).toEqual({ kind: 'transcript' })
  expect(readStop({ stop_hook_active: false })).toEqual({ kind: 'transcript' })
  for (const payload of [null, 'Stop', {}, { stop_hook_active: 'true' }, { stop_hook_active: 1 }, { stop_hook_active: false, last_assistant_message: 42 }]) {
    expect(readStop(payload), JSON.stringify(payload)).toEqual({ kind: 'malformed' })
  }
})

test('renderTranscript labels each row with text by its role and leaves out rows with none', () => {
  expect(renderTranscript([])).toBe('')
  expect(
    renderTranscript([
      { role: 'user', text: 'a' },
      { role: 'assistant', text: '' },
      { role: 'assistant', text: 'b\nc' },
    ]),
  ).toBe('[user] a\n\n[assistant] b\nc')
})

test('outcomeOf: only a FAIL blocks, and a skip leaves its notice as the receipt', () => {
  const scorecard = (verdict: 'PASS' | 'UNCERTAIN' | 'FAIL', risk: number): ReviewResult => ({ kind: 'scorecard', verdict, risk, scorecard: 'card' })
  expect(outcomeOf(scorecard('FAIL', 0.93))).toEqual({
    kind: 'block',
    reason: 'Stop gate review ERROR @0.93:\ncard\nFrom the cc-modpack Stop gate, not the user. @ is the highest P(defect); the gate blocks from 0.90. Fix each material defect above, or say in one line why the judge is wrong, then finish.',
    toast: 'cc-modpack: Stop gate review ERROR @0.93. Claude goes on with the scorecard.',
  })
  expect(outcomeOf(scorecard('UNCERTAIN', 0.12))).toEqual({ kind: 'settle', toast: 'cc-modpack: Stop gate review WARN @0.12.' })
  expect(outcomeOf(scorecard('PASS', 0))).toEqual({ kind: 'settle', toast: 'cc-modpack: Stop gate review PASS @0.00.' })
  expect(outcomeOf({ kind: 'skipped', reason: 'judge request timed out' })).toEqual(skipOf('judge request timed out'))
  expect(skipOf('the Stop event was malformed')).toEqual({
    kind: 'skip',
    receipt: 'review skipped: the Stop event was malformed',
    toast: 'cc-modpack: Stop gate review skipped: the Stop event was malformed.',
  })
})
