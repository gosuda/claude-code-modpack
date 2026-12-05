import type { On } from 'claude-code'
import { expect, mock, test, type Engine } from 'claude-code/testing'
import { callKey, canonical, LoopGuard, MAX_AGENTS, MAX_DEPTH, MAX_KEYS, refusal, TooDeep } from '../hooks/features/loop-guard.lib'

const MARKER = 'loop-marker-7f3a'
const REASON = refusal('Bash', 4)
const OK = { result: { stdout: 'ok', stderr: '', interrupted: false } }

/** The engine beneath the pack: Bash runs, a command starting with "false" errors, and a prompt enters. Returns the commands that ran. */
function bottom(on: On): string[] {
  const ran: string[] = []
  on('tool.call', ($$, e) => {
    const command = e.tool === 'Bash' ? e.command : e.tool
    ran.push(command)
    return command.startsWith('false') ? { isError: true, result: 'exit 1', text: 'exit 1' } : OK
  })
  on('prompt.submit', ($$, e) => ({ text: e.text }))
  return ran
}

const bash = ($: Engine, command: string, agentId?: string) =>
  $.tool.call(agentId === undefined ? { tool: 'Bash', command } : { tool: 'Bash', command, agentId })
const prompt = ($: Engine) => $.prompt.submit({ text: 'try something else', wait: false, origin: { kind: 'composer' } })

/** Runs the call `times` times in sequence and answers each refusal, or 'ran'. */
async function repeat($: Engine, times: number, command: string, agentId?: string): Promise<string[]> {
  const outcomes: string[] = []
  for (let n = 0; n < times; n += 1) outcomes.push((await bash($, command, agentId)).deny ?? 'ran')
  return outcomes
}

const ran4 = ['ran', 'ran', 'ran', 'ran'] as const

/** A leaf inside `depth` arrays. */
function nested(depth: number): unknown {
  let value: unknown = 'leaf'
  for (let n = 0; n < depth; n += 1) value = [value]
  return value
}

test('off: the loop guard registers nothing, so every repeat runs', { options: { loop_guard_limit: 1 } }, async ($, on) => {
  const ran = bottom(on)
  expect(await repeat($, 8, 'echo same')).toEqual(Array(8).fill('ran'))
  expect(ran.length).toBe(8)
  expect(await prompt($)).toEqual({ text: 'try something else' })
})

test('on: four identical calls run, the fifth is refused with the reason, and a refusal keeps the streak', { options: { loop_guard: true } }, async ($, on) => {
  const ran = bottom(on)
  expect(await repeat($, 6, 'echo ' + MARKER)).toEqual([...ran4, REASON, REASON])
  expect(ran.length).toBe(4)
  expect(REASON).toBe('Refused by the loop guard: this exact Bash call already ran 4 times in a row. Change your approach instead of repeating it.')
  expect(REASON.includes(MARKER)).toBe(false)
})

test('a different failing call keeps the streak; a different successful call resets it', { options: { loop_guard: true } }, async ($, on) => {
  bottom(on)
  expect(await repeat($, 4, 'echo same')).toEqual(ran4)
  expect(await repeat($, 1, 'false other')).toEqual(['ran'])
  expect(await repeat($, 1, 'echo same')).toEqual([REASON])
  expect(await repeat($, 1, 'echo other')).toEqual(['ran'])
  expect(await repeat($, 5, 'echo same')).toEqual([...ran4, REASON])
})

test('identical failing calls count too, whatever succeeded before them', { options: { loop_guard: true } }, async ($, on) => {
  bottom(on)
  expect(await repeat($, 1, 'echo first')).toEqual(['ran'])
  expect(await repeat($, 5, 'false again')).toEqual([...ran4, REASON])
})

test('each agent keeps its own streak, and a prompt resets every streak', { options: { loop_guard: true } }, async ($, on) => {
  bottom(on)
  expect(await repeat($, 4, 'echo same')).toEqual(ran4)
  expect(await repeat($, 5, 'echo same', 'a1')).toEqual([...ran4, REASON])
  expect(await repeat($, 1, 'echo same')).toEqual([REASON])
  expect(await repeat($, 1, 'echo same', 'a2')).toEqual(['ran'])
  // A success in a1 resets a1 alone.
  expect(await repeat($, 1, 'echo other', 'a1')).toEqual(['ran'])
  expect(await repeat($, 1, 'echo same')).toEqual([REASON])
  expect(await prompt($)).toEqual({ text: 'try something else' })
  expect(await repeat($, 1, 'echo same')).toEqual(['ran'])
  expect(await repeat($, 1, 'echo same', 'a2')).toEqual(['ran'])
})

test(
  "a plugin's own call on $, such as /omfg's confirm dialog, is not the model's: it runs, and neither counts nor resets a streak",
  {
    options: { loop_guard: true, loop_guard_limit: 1 },
    plugins: [
      {
        name: 'caller',
        register(on) {
          on('command.run', { command: 'plugin-calls' }, async ($) => {
            const outcomes: string[] = []
            for (const command of ['echo same', 'echo same', 'echo other']) outcomes.push((await $.tool.call({ tool: 'Bash', command })).deny ?? 'ran')
            return { text: outcomes.join(',') }
          })
        },
      },
    ],
  },
  async ($, on) => {
    const ran = bottom(on)
    expect(await repeat($, 1, 'echo same')).toEqual(['ran'])
    const called = await $.command.run({ command: 'plugin-calls', args: '', origin: { kind: 'composer' }, presentation: { isFullscreen: false, columns: 100 } })
    expect(called.text).toBe('ran,ran,ran')
    // The plugin's successful 'echo other' reset nothing: the model's streak on 'echo same' stands.
    expect(await repeat($, 1, 'echo same')).toEqual([refusal('Bash', 1)])
    expect(ran).toEqual(['echo same', 'echo same', 'echo same', 'echo other'])
  },
)

test('the limit comes from its setting', { options: { loop_guard: true, loop_guard_limit: 1 } }, async ($, on) => {
  bottom(on)
  expect(await repeat($, 2, 'echo same')).toEqual(['ran', refusal('Bash', 1)])
})

test('key order, the call id and the label never split one call; a different argument does', { options: { loop_guard: true } }, async ($, on) => {
  const ran = bottom(on)
  for (let n = 0; n < 2; n += 1) {
    await $.tool.call({ tool: 'Bash', command: 'echo same', timeout: 5000, description: 'Echo (call ' + n + ')' })
    await $.tool.call({ tool: 'Bash', timeout: 5000, command: 'echo same' })
  }
  expect((await $.tool.call({ tool: 'Bash', command: 'echo same', timeout: 5000 })).deny).toBe(REASON)
  expect((await $.tool.call({ tool: 'Bash', command: 'echo same', timeout: 6000 })).deny).toBe(undefined)
  expect(ran.length).toBe(5)
})

test('parallel identical calls count as they start', { options: { loop_guard: true } }, async ($, on) => {
  let ran = 0
  let open = () => {}
  const gate = new Promise<void>((resolve) => {
    open = resolve
  })
  // Holds every call that reaches the engine until four have, so all six start before any ends.
  on('tool.call', async () => {
    ran += 1
    if (ran === 4) open()
    await gate
    return OK
  })
  const outcomes = await Promise.all(Array.from({ length: 6 }, () => bash($, 'echo same')))
  expect(outcomes.map((outcome) => outcome.deny ?? 'ran').sort()).toEqual([...ran4, REASON, REASON].sort())
  expect(ran).toBe(4)
})

test('a check that fails lets the call run and leaves a receipt in /modpack', { options: { loop_guard: true } }, async ($, on) => {
  const ran = bottom(on)
  mock.env(on, {})
  on('settings.read', () => ({ value: {} }))
  // Workflow passes its args to the script verbatim, so a model can nest them past MAX_DEPTH.
  expect((await $.tool.call({ tool: 'Workflow', args: nested(MAX_DEPTH + 1) })).deny).toBe(undefined)
  expect(ran).toEqual(['Workflow'])
  const status = await $.command.run({
    command: 'modpack',
    args: '',
    origin: { kind: 'composer' },
    presentation: { isFullscreen: false, columns: 100 },
  })
  expect(status.text ?? '').toMatch(/Loop guard +on, fell back: a check failed, so a call ran unguarded\n/)
})

test('canonical sorts keys at every depth and drops undefined fields', () => {
  expect(canonical({ b: 1, a: [{ d: 2, c: 'x' }, null], u: undefined, é: true })).toBe('{"a":[{"c":"x","d":2},null],"b":1,"é":true}')
})

test('canonical nests MAX_DEPTH objects and arrays, and refuses one more with TooDeep', () => {
  expect(canonical(nested(MAX_DEPTH))).toBe('['.repeat(MAX_DEPTH) + '"leaf"' + ']'.repeat(MAX_DEPTH))
  expect(() => canonical(nested(MAX_DEPTH + 1))).toThrow(TooDeep)
  expect(() => canonical({ a: nested(MAX_DEPTH) })).toThrow(TooDeep)
})

test('callKey keys the tool and its arguments, never the envelope or a label', () => {
  const key = callKey('Bash', { tool: 'Bash', command: 'ls', timeout: 1 })
  expect(callKey('Bash', { timeout: 1, command: 'ls', tool_use_id: 'toolu_1', agentId: 'a1', requestMeta: {} })).toBe(key)
  expect(callKey('Bash', { command: 'ls', timeout: 1, description: 'List files (call 2 of 6)' })).toBe(key)
  expect(callKey('Agent', { prompt: 'p', description: 'Explore (try 2)' })).toBe(callKey('Agent', { prompt: 'p', description: 'Explore' }))
  expect(callKey('Bash', { command: 'ls', timeout: 2 })).not.toBe(key)
  expect(callKey('mcp__x__Bash', { command: 'ls', timeout: 1 })).not.toBe(key)
  expect(callKey('mcp__x__Bash', { command: 'ls', timeout: 1, description: 'a' })).not.toBe(callKey('mcp__x__Bash', { command: 'ls', timeout: 1, description: 'b' }))
  expect(callKey('TaskCreate', { subject: 's', description: 'a' })).not.toBe(callKey('TaskCreate', { subject: 's', description: 'b' }))
  expect(callKey('Write', { file_path: 'a', content: 'x'.repeat(1_000_000) }).length).toBeLessThan(16)
})

test('the caps drop the agent or key used longest ago, which only lets calls run', () => {
  const agents = new LoopGuard(1)
  expect(agents.admit(undefined, 'k')).toBe(true)
  for (let n = 1; n < MAX_AGENTS; n += 1) agents.admit('agent ' + n, 'k')
  expect(agents.admit(undefined, 'k')).toBe(false)
  for (let n = 1; n <= MAX_AGENTS; n += 1) agents.admit('more ' + n, 'k')
  expect(agents.admit(undefined, 'k')).toBe(true)

  const keys = new LoopGuard(1)
  keys.admit(undefined, 'first')
  for (let n = 1; n < MAX_KEYS; n += 1) keys.admit(undefined, 'key ' + n)
  expect(keys.admit(undefined, 'first')).toBe(false)
  for (let n = 1; n <= MAX_KEYS; n += 1) keys.admit(undefined, 'more ' + n)
  expect(keys.admit(undefined, 'first')).toBe(true)
})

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

type Step = { readonly kind: 'prompt' } | { readonly kind: 'call'; readonly agent: string | undefined; readonly key: string; readonly ok: boolean }

/** The oracle: scans every admitted call and prompt so far, as the plan's rule reads, with no state of its own. */
function oracleRuns(history: readonly Step[], limit: number, agent: string | undefined, key: string): boolean {
  let count = 0
  for (const step of history) {
    if (step.kind === 'prompt') count = 0
    else if (step.agent === agent && step.key === key) count += 1
    else if (step.agent === agent && step.ok) count = 0
  }
  return count < limit
}

test('property: the counter resets on a prompt or a different successful call, and only then', () => {
  const mismatches: string[] = []
  let refusals = 0
  for (let seed = 1; seed <= 300; seed += 1) {
    const random = generator(seed)
    const below = (n: number): number => Math.floor(random() * n)
    const limit = 1 + Math.floor(random() * 5)
    const guard = new LoopGuard(limit)
    const history: Step[] = []
    for (let n = 0; n < 80; n += 1) {
      if (random() < 0.1) {
        guard.reset()
        history.push({ kind: 'prompt' })
        continue
      }
      const agent = below(3)
      const step: Step = { kind: 'call', agent: agent === 0 ? undefined : 'a' + agent, key: 'k' + below(3), ok: random() < 0.6 }
      const expected = oracleRuns(history, limit, step.agent, step.key)
      const admitted = guard.admit(step.agent, step.key)
      if (admitted !== expected) mismatches.push('seed ' + seed + ' step ' + n)
      if (!admitted) {
        refusals += 1
        continue
      }
      history.push(step)
      if (step.ok) guard.succeeded(step.agent, step.key)
    }
  }
  expect(mismatches).toEqual([])
  // The sequences reach the limit often enough to test it.
  expect(refusals).toBeGreaterThan(500)
})
