import type { EngineInterface, HttpResponse } from 'claude-code'
import * as v from '../vendor/valibot/index.mjs'
import type { Judge, JudgeBackend, ModpackConfig, Secret } from './config'
import { FEATURES, PLUGIN, VERSION, type FeatureId } from './features'
import {
  buildQuestions,
  combineVerdicts,
  deriveVerdict,
  renderScorecard,
  reviewParts,
  riskOf,
  type Answer,
  type Answers,
  type PartResult,
  type Question,
  type Questions,
  type ReviewParts,
  type Subject,
  type Verdict,
} from './judge.lib'
import { JUDGE_KEY_FIELDS, howToSet, readEnvKeys, type EnvKeys, type ProcessHost } from './key-variable'
import type { Outbound } from './outbound'
import { oneLine, type Receipts } from './receipts'

// The judge's client: a System One request per part of a review, sent to
// TypeSafe or OpenRouter Decisions, and its answer checked before any number
// in it is used.
//
// The wire follows omp's packages/ai/src/judgment/{types,systemone,wire}.ts
// (MIT, oh-my-pi 19.4.3, commit cadb3e7) and the transport rules of
// dstack-reflector's scripts/codex-reflector.py (Apache License 2.0, commit
// ec7e529), rewritten here: a transient failure is sent once more at once,
// with no backoff, since a sleep would spend the calling hook's 10 s budget
// (HookBudget) where a fetch spends none; at most 8 calls in flight per load, not per review; and a
// stop after HTTP 401 or 403 lasts for the load, not one review.
//
// Neither ask nor review throws: each resolves an answer or the cause of
// none, which a feature shows as notice(cause), "review skipped: <cause>".
// They are top-level functions that take `$`, because validate refuses `$`
// passed to a method.

/** The parts of `$` the judge uses. The engine's `$` is one. */
export type Host = ProcessHost & {
  readonly http: Pick<EngineInterface['http'], 'fetch'>
  readonly clock: Pick<EngineInterface['clock'], 'now'>
}

export type AskResult =
  | { readonly kind: 'answered'; readonly answers: Answers; readonly model: string }
  | { readonly kind: 'unavailable'; readonly reason: string }

export type ReviewResult =
  | { readonly kind: 'scorecard'; readonly verdict: Verdict; readonly risk: number; readonly scorecard: string }
  | { readonly kind: 'skipped'; readonly reason: string }

/** Each review, and each ask, has this long from its call to its last answer. */
export const DEADLINE_MS = 90_000
/** Sends per call: a transient failure is sent once more, at once. */
export const ATTEMPTS = 2
/** The statuses a second send may get past: a server or gateway error. A 429 is not one: a send at once meets the same limit. */
export const RETRIED: ReadonlySet<number> = new Set([500, 502, 503, 504])
/** The most judge calls in flight at once in one load of the module. */
export const MAX_IN_FLIGHT = 8
/** /modpack's line for each judge feature while judge_backend is openrouter (docs/spikes.md S6 is owed). */
export const OPENROUTER_UNCHECKED = 'OpenRouter judge: not yet checked against the live service'

const PATHS: { readonly [B in JudgeBackend]: string } = { typesafe: '/v1/systemone', openrouter: '/api/alpha/decisions' }
const KEY_NAMES: { readonly [B in JudgeBackend]: string } = { typesafe: 'TypeSafe', openrouter: 'OpenRouter' }
// OpenRouter lists TypeSafe's Jev 1.14 as typesafe/jev-1.14 (omp,
// packages/catalog/src/compat/rules/providers/openrouter.kdl). That it is the
// model the pack's default id names, jev-1.14.0, is owed to S6.
const OPENROUTER_MODELS: ReadonlyMap<string, string> = new Map([['jev-1.14.0', 'typesafe/jev-1.14']])

// The pack's own name and version, as routes.ts sends to a provider, in place of the engine's default.
const USER_AGENT = PLUGIN + '/' + VERSION
const TIMED_OUT = 'judge request timed out'
const MALFORMED = 'judge answer was malformed'
const REFUSED = 'judge refused to answer'

// The model id is printed into a scorecard the session's model reads, so it
// takes config.ts's model-id shape.
const Reply = v.object({
  answers: v.record(v.string(), v.unknown()),
  model: v.pipe(v.string(), v.regex(/^[A-Za-z0-9][A-Za-z0-9._:/@+-]{0,127}$/)),
})
const Probability = v.pipe(v.number(), v.minValue(0), v.maxValue(1))
const NoulReply = v.object({ type: v.literal('noul'), noul: Probability })
const ScoreReply = v.object({ type: v.literal('score'), probabilities: v.record(v.string(), v.unknown()) })
const RefusalReply = v.object({ type: v.literal('refusal') })

/**
 * The judge of one load of the module: its settings, the variable its key
 * may come from, the outbound gate every text passes, the load's in-flight
 * slots, and whether it stopped. register.ts makes it (judgeFor) only while
 * a feature that uses the judge is on.
 */
export class JudgeClient {
  readonly settings: Judge
  readonly env: EnvKeys
  readonly outbound: Outbound
  readonly #fellBack: (note: string) => void
  readonly #waiting: (() => void)[] = []
  #inFlight = 0
  #stopCause: string | null = null
  #isKeyNoted = false

  constructor(settings: Judge, env: EnvKeys, outbound: Outbound, fellBack: (note: string) => void) {
    this.settings = settings
    this.env = env
    this.outbound = outbound
    this.#fellBack = fellBack
  }

  /** The key in use, first found: the judge key variable's, the backend's own variable's, the key field's. */
  get key(): Secret | null {
    return this.env.judge.key ?? this.env.key(JUDGE_KEY_FIELDS[this.settings.backend]) ?? this.settings.key
  }

  /** The key to send, or why nothing may be sent: the judge stopped, or no usable key is set. Call it after readEnvKeys. */
  admit(): { readonly key: string } | { readonly cause: string } {
    if (this.#stopCause !== null) return { cause: this.#stopCause }
    const { key } = this
    if (key !== null) return { key: key.reveal() }
    const { name } = this.env.judge
    const how = howToSet(this.env, JUDGE_KEY_FIELDS[this.settings.backend])
    return { cause: `no usable ${KEY_NAMES[this.settings.backend]} key is set` + (name === null ? '' : `, and $${name} gave none`) + '; ' + how }
  }

  /** Stops the judge for the rest of the load. The first stop leaves a receipt. */
  stop(cause: string): void {
    if (this.#stopCause !== null) return
    this.#stopCause = cause
    this.#fellBack('the judge stopped for this load: ' + cause)
  }

  /** Leaves a receipt, once per load, when the variable named could not be used. */
  noteKeyRead(): void {
    const { read } = this.env.judge
    if (this.#isKeyNoted || read?.kind !== 'failed') return
    this.#isKeyNoted = true
    this.#fellBack(read.reason + ', so the judge uses its key field')
  }

  /** Waits, first come first served, for one of the load's MAX_IN_FLIGHT slots. Resolves the call that frees it. */
  async slot(): Promise<() => void> {
    if (this.#inFlight < MAX_IN_FLIGHT) this.#inFlight += 1
    else await new Promise<void>((resolve) => this.#waiting.push(resolve))
    let isFree = false
    return () => {
      if (isFree) return
      isFree = true
      // A waiter takes the slot over, so the count stands.
      const next = this.#waiting.shift()
      if (next === undefined) this.#inFlight -= 1
      else next()
    }
  }
}

/**
 * The load's judge while a feature that uses one is on, else null. The
 * judge settings are one for all such features (config.ts). While the backend
 * is OpenRouter, each such feature's /modpack line says it is unchecked; a
 * stop after HTTP 401 or 403 leaves a receipt on each.
 */
export function judgeFor(config: ModpackConfig, env: EnvKeys, outbound: Outbound, receipts: Receipts): JudgeClient | null {
  const users = judgeUsers(config)
  const settings = judgeSettings(config)
  if (settings === null) return null
  if (settings.backend === 'openrouter') for (const id of users) receipts.note(id, OPENROUTER_UNCHECKED)
  return new JudgeClient(settings, env, outbound, (note) => {
    for (const id of users) receipts.fellBack(id, note)
  })
}

/** The switched-on features that use the judge, in feature-table order. */
function judgeUsers(config: ModpackConfig): readonly FeatureId[] {
  return FEATURES.flatMap(({ id }) => {
    const feature = config[id]
    return feature.enabled && 'judge' in feature ? [id] : []
  })
}

/** The judge settings, one for every feature that uses the judge (config.ts), or null while none is on. */
export function judgeSettings(config: ModpackConfig): Judge | null {
  for (const id of judgeUsers(config)) {
    const feature = config[id]
    if (feature.enabled && 'judge' in feature) return feature.judge
  }
  return null
}

/**
 * Asks the judge the questions about the state, in one call. Every state
 * value and every question text passes the outbound gate; question ids and
 * state keys are sent as they are, so they must be fixed names, never text
 * from the session.
 */
export async function ask($: Host, judge: JudgeClient, state: { readonly [key: string]: string }, questions: Questions): Promise<AskResult> {
  try {
    const deadline = (await $.clock.now()) + DEADLINE_MS
    await readEnvKeys($, judge.env)
    judge.noteKeyRead()
    const admitted = judge.admit()
    if ('cause' in admitted) return { kind: 'unavailable', reason: admitted.cause }
    let sentState: { readonly [key: string]: string }
    let sentQuestions: Questions
    try {
      sentState = Object.fromEntries(Object.entries(state).map(([key, value]) => [key, judge.outbound.redact(value)]))
      sentQuestions = redactQuestions(judge.outbound, questions)
    } catch (error) {
      return { kind: 'unavailable', reason: maskFailed(error) }
    }
    const result = await call($, judge, sentState, sentQuestions, deadline)
    return 'cause' in result ? { kind: 'unavailable', reason: result.cause } : { kind: 'answered', answers: result.answers, model: result.model }
  } catch (error) {
    return { kind: 'unavailable', reason: 'the judge failed: ' + oneLine(error) }
  }
}

/**
 * Reviews the subject: masks it through the outbound gate, splits it into
 * parts (reviewParts), asks each part the route's questions, and computes the
 * verdict and the scorecard from the answers. A part the judge did not answer
 * leaves the review without a verdict unless another part FAILs.
 */
export async function review($: Host, judge: JudgeClient, subject: Subject): Promise<ReviewResult> {
  try {
    const deadline = (await $.clock.now()) + DEADLINE_MS
    await readEnvKeys($, judge.env)
    judge.noteKeyRead()
    const admitted = judge.admit()
    if ('cause' in admitted) return { kind: 'skipped', reason: admitted.cause }
    let parts: ReviewParts
    let questions: Questions
    try {
      // Masked before it is cut, so no cut splits a secret.
      parts = reviewParts(redactSubject(judge.outbound, subject))
      const file = subject.route === 'write' ? subject.file : ''
      questions = redactQuestions(judge.outbound, buildQuestions(subject.route, file, parts.completenessJudged))
    } catch (error) {
      return { kind: 'skipped', reason: maskFailed(error) }
    }
    const results = await Promise.all(parts.states.map((state) => call($, judge, state, questions, deadline)))
    const verdict = combineVerdicts(results.map((result) => ('cause' in result ? null : deriveVerdict(subject.route, result.answers))))
    if (verdict === null) {
      const failed = results.find((result) => 'cause' in result)
      return { kind: 'skipped', reason: failed !== undefined && 'cause' in failed ? failed.cause : 'the judge gave no verdict' }
    }
    return { kind: 'scorecard', verdict, risk: riskOf(subject.route, results), scorecard: renderScorecard(subject.route, results, parts.completenessJudged) }
  } catch (error) {
    return { kind: 'skipped', reason: 'the judge failed: ' + oneLine(error) }
  }
}

function maskFailed(error: unknown): string {
  return 'the text could not be masked: ' + oneLine(error)
}

function redactSubject(outbound: Outbound, subject: Subject): Subject {
  const redact = (text: string): string => outbound.redact(text)
  switch (subject.route) {
    case 'write':
      return {
        route: 'write',
        file: redact(subject.file),
        text: redact(subject.text),
        ...(subject.request === undefined ? {} : { request: redact(subject.request) }),
      }
    case 'plan':
      return { route: 'plan', text: redact(subject.text) }
    case 'stop':
      return { route: 'stop', text: redact(subject.text) }
    default: {
      const unknown: never = subject
      return unknown
    }
  }
}

function redactQuestions(outbound: Outbound, questions: Questions): Questions {
  const redact = (text: string): string => outbound.redact(text)
  const sent: { [id: string]: Question } = {}
  for (const [id, question] of Object.entries(questions)) {
    switch (question.type) {
      case 'noul': {
        const { criteria } = question
        sent[id] = {
          type: 'noul',
          instructions: redact(question.instructions),
          ...(criteria === undefined ? {} : { criteria: { true: redact(criteria.true), false: redact(criteria.false) } }),
        }
        break
      }
      case 'score': {
        const [lowest, next, ...higher] = question.criteria
        sent[id] = { type: 'score', instructions: redact(question.instructions), criteria: [redact(lowest), redact(next), ...higher.map(redact)] }
        break
      }
      default: {
        const unknown: never = question
        return unknown
      }
    }
  }
  return sent
}

/**
 * One judge call: waits for a slot, then sends under the time left to the
 * deadline, with redirects not followed. A thrown fetch or a RETRIED status
 * is sent once more at once. A 401 or 403 stops the judge.
 */
async function call(
  $: Host,
  judge: JudgeClient,
  state: { readonly [key: string]: string },
  questions: Questions,
  deadline: number,
): Promise<PartResult> {
  const free = await judge.slot()
  try {
    let failure: PartResult = { cause: TIMED_OUT }
    for (let attempt = 0; attempt < ATTEMPTS; attempt += 1) {
      // Checked at each attempt: the judge may have stopped, or the time run out, meanwhile.
      const admitted = judge.admit()
      if ('cause' in admitted) return { cause: admitted.cause }
      const left = deadline - (await $.clock.now())
      if (left <= 0) return { cause: TIMED_OUT }
      const { backend, origin, model } = judge.settings
      let response: HttpResponse
      try {
        response = await $.http.fetch(origin + PATHS[backend], {
          method: 'POST',
          headers: { Authorization: 'Bearer ' + admitted.key, 'Content-Type': 'application/json', Accept: 'application/json', 'user-agent': USER_AGENT },
          body: JSON.stringify({ model: backend === 'openrouter' ? (OPENROUTER_MODELS.get(model) ?? model) : model, state, questions }),
          redirect: 'manual',
          timeoutMs: Math.ceil(left),
        })
      } catch (error) {
        if ((await $.clock.now()) >= deadline) return { cause: TIMED_OUT }
        failure = { cause: 'judge request failed: ' + oneLine(error) }
        continue
      }
      const failed = `judge request failed: HTTP ${response.status}`
      if (response.status === 401 || response.status === 403) {
        judge.stop(failed)
        return { cause: failed }
      }
      if (response.ok) return readReply(response.text, questions)
      if (!RETRIED.has(response.status)) return { cause: failed }
      failure = { cause: failed }
    }
    return failure
  } finally {
    free()
  }
}

/** The answers to the questions, checked; any id missing, number outside [0,1], refusal or bad model makes none. */
function readReply(text: string, questions: Questions): PartResult {
  let payload: unknown
  try {
    payload = JSON.parse(text)
  } catch {
    return { cause: MALFORMED }
  }
  const reply = v.safeParse(Reply, payload)
  if (!reply.success) return { cause: MALFORMED }
  const answers: { [id: string]: Answer } = {}
  for (const [id, question] of Object.entries(questions)) {
    const raw: unknown = Object.hasOwn(reply.output.answers, id) ? reply.output.answers[id] : undefined
    if (raw === undefined) return { cause: MALFORMED }
    if (v.is(RefusalReply, raw)) return { cause: REFUSED }
    const answer = readAnswer(question, raw)
    if (answer === null) return { cause: MALFORMED }
    answers[id] = answer
  }
  return { answers, model: reply.output.model }
}

function readAnswer(question: Question, raw: unknown): Answer | null {
  switch (question.type) {
    case 'noul': {
      const parsed = v.safeParse(NoulReply, raw)
      return parsed.success ? { type: 'noul', noul: parsed.output.noul } : null
    }
    case 'score': {
      const parsed = v.safeParse(ScoreReply, raw)
      if (!parsed.success) return null
      const probabilities: { [level: string]: number } = {}
      for (let level = 0; level < question.criteria.length; level += 1) {
        const key = String(level)
        const value = v.safeParse(Probability, Object.hasOwn(parsed.output.probabilities, key) ? parsed.output.probabilities[key] : undefined)
        if (!value.success) return null
        probabilities[key] = value.output
      }
      return { type: 'score', probabilities }
    }
    default: {
      const unknown: never = question
      return unknown
    }
  }
}
