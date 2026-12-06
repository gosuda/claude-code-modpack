import type { HttpInit, HttpResponse, ProcessRunResult } from 'claude-code'
import { expect, test } from 'claude-code/testing'
import { parse } from '../hooks/core/config'
import { ask, judgeFor, judgeSettings, type Host } from '../hooks/core/judge'
import { KeyVariable, readKeyVariable, type ProcessHost } from '../hooks/core/key-variable'
import { Receipts } from '../hooks/core/receipts'
import { Outbound } from '../hooks/core/outbound'
import { withVariableKey } from '../hooks/features/secret-masking.lib'

// Fake keys, made at random when the tests run, so no file holds a key-shaped value.
const fakeKey = (prefix: string): string => prefix + Array.from({ length: 32 }, () => Math.floor(Math.random() * 36).toString(36)).join('')
const KEY = fakeKey('ts1.')
const FIELD_KEY = fakeKey('ts2.')

const redacted = (label: string): string => `⟦SECRET:${label}:REDACTED⟧`
const ran = (exitCode: number, stdout: string): ProcessRunResult => ({ exitCode, stdout, stderr: '', isStdoutTruncated: false, isStderrTruncated: false })

/** A host whose commands answer by their executable; a missing one cannot start. */
function host(answers: { readonly printenv?: ProcessRunResult; readonly powershell?: ProcessRunResult }): { readonly $: ProcessHost; readonly argvs: (readonly string[])[] } {
  const argvs: (readonly string[])[] = []
  return {
    argvs,
    $: {
      process: {
        run: async (argv) => {
          argvs.push(argv)
          const answer = argv[0] === 'printenv' ? answers.printenv : argv[0] === 'powershell' ? answers.powershell : undefined
          if (answer === undefined) throw new Error('ENOENT: Executable not found in $PATH: "' + argv[0] + '"')
          return answer
        },
      },
    },
  }
}

test('judge_key_variable takes a variable name or nothing, and refuses anything else', () => {
  const judgeOf = (value: string) => {
    const { config, issues } = parse({ stop_gate: true, judge_key_variable: value })
    return { variable: config.stop_gate.enabled ? config.stop_gate.judge.keyVariable : undefined, issues: issues.map((issue) => issue.key) }
  }
  expect(judgeOf('TYPESAFE_API_KEY')).toEqual({ variable: 'TYPESAFE_API_KEY', issues: [] })
  expect(judgeOf('  _key2 ')).toEqual({ variable: '_key2', issues: [] })
  expect(judgeOf('')).toEqual({ variable: null, issues: [] })
  for (const bad of ['2KEY', 'MY-KEY', 'A B', "K'); rm -rf ~ #", '$KEY', 'K'.repeat(129)]) {
    expect(judgeOf(bad), bad).toEqual({ variable: null, issues: ['judge_key_variable'] })
  }
})

test('no name reads nothing', async () => {
  const { $, argvs } = host({})
  const variable = new KeyVariable(null)
  expect(await readKeyVariable($, variable)).toEqual({ kind: 'unnamed' })
  expect(variable.key).toBeNull()
  expect(argvs).toEqual([])
})

test('printenv reads the value once per load, without its line break', async () => {
  const { $, argvs } = host({ printenv: ran(0, KEY + '\n') })
  const variable = new KeyVariable('JUDGE_KEY')
  expect(variable.read).toBeNull()
  const [first, second] = await Promise.all([readKeyVariable($, variable), readKeyVariable($, variable)])
  expect(first.kind === 'set' ? first.key.reveal() : first).toBe(KEY)
  expect(second).toBe(first)
  expect(await readKeyVariable($, variable)).toBe(first)
  expect(variable.key?.reveal()).toBe(KEY)
  expect(argvs).toEqual([['printenv', 'JUDGE_KEY']])
})

test('an unset or empty variable gives no key', async () => {
  expect(await readKeyVariable(host({ printenv: ran(1, '') }).$, new KeyVariable('K'))).toEqual({ kind: 'unset' })
  expect(await readKeyVariable(host({ printenv: ran(0, '\n') }).$, new KeyVariable('K'))).toEqual({ kind: 'unset' })
  expect(await readKeyVariable(host({ powershell: ran(0, '') }).$, new KeyVariable('K'))).toEqual({ kind: 'unset' })
})

test('where printenv cannot start, PowerShell reads the variable by its checked name', async () => {
  const { $, argvs } = host({ powershell: ran(0, KEY) })
  const read = await readKeyVariable($, new KeyVariable('JUDGE_KEY'))
  expect(read.kind === 'set' ? read.key.reveal() : read).toBe(KEY)
  expect(argvs).toEqual([
    ['printenv', 'JUDGE_KEY'],
    ['powershell', '-NoProfile', '-NonInteractive', '-Command', "[Console]::Out.Write([Environment]::GetEnvironmentVariable('JUDGE_KEY'))"],
  ])
})

test('a read that fails, or a value that is no usable key, gives the cause and never the value', async () => {
  const neither = await readKeyVariable(host({}).$, new KeyVariable('K'))
  expect(neither.kind).toBe('failed')
  expect(neither.kind === 'failed' ? neither.reason : '').toMatch(/^\$K could not be read: printenv .*ENOENT.*; PowerShell .*ENOENT/)
  expect(await readKeyVariable(host({ printenv: ran(2, '') }).$, new KeyVariable('K'))).toEqual({
    kind: 'failed',
    reason: '$K could not be read: printenv exited with 2; PowerShell ENOENT: Executable not found in $PATH: "powershell"',
  })
  const spaced = await readKeyVariable(host({ printenv: ran(0, 'two words ' + KEY + '\n') }).$, new KeyVariable('K'))
  expect(spaced).toEqual({ kind: 'failed', reason: '$K is not a usable key: use printable ASCII with no spaces' })
})

test("the outbound gate and Secret masking take the variable's key as an own key once it is read", async () => {
  const variable = new KeyVariable('JUDGE_KEY')
  const outbound = new Outbound({}, variable)
  expect(outbound.redact('key ' + KEY)).toBe('key ' + KEY)
  const read = await readKeyVariable(host({ printenv: ran(0, KEY + '\n') }).$, variable)
  expect(outbound.redact('key ' + KEY + '.')).toBe('key ' + redacted('JUDGE_KEY_VARIABLE') + '.')
  const own = [{ label: 'TYPESAFE_KEY', value: 'short' }]
  expect(withVariableKey(own, read)).toEqual([{ label: 'JUDGE_KEY_VARIABLE', value: KEY }, ...own])
  expect(withVariableKey(own, { kind: 'unset' })).toBe(own)
})

// --- The judge with a key variable.

const QUESTIONS = { q: { type: 'noul', instructions: 'Is it x?' } } as const
const answered = (): HttpResponse => ({ status: 200, ok: true, headers: {}, text: JSON.stringify({ answers: { q: { type: 'noul', noul: 0.1 } }, model: 'jev-1.14.0' }) })

/** One judge with the options and the variable's answer, the receipts, and each Authorization header it sent. */
function judged(options: Record<string, unknown>, printenv: ProcessRunResult) {
  const { config } = parse({ stop_gate: true, ...options })
  const variable = new KeyVariable(judgeSettings(config)?.keyVariable ?? null)
  const receipts = new Receipts()
  const judge = judgeFor(config, variable, new Outbound(options, variable), receipts)
  if (judge === null) throw new Error('no judge')
  const sent: string[] = []
  const $: Host = {
    ...host({ printenv }).$,
    http: {
      fetch: async (url: string, init?: HttpInit) => {
        const headers: Record<string, string> = { ...(init?.headers ?? {}) }
        sent.push(headers['Authorization'] ?? '')
        return answered()
      },
    },
    clock: { now: async () => 0 },
  }
  return { $, judge, receipts, sent }
}

test("the variable's key wins over the key field, and an unset variable leaves the key field's", async () => {
  const both = judged({ typesafe_key: FIELD_KEY, judge_key_variable: 'JUDGE_KEY' }, ran(0, KEY + '\n'))
  expect((await ask(both.$, both.judge, { s: 'x' }, QUESTIONS)).kind).toBe('answered')
  expect(both.sent).toEqual(['Bearer ' + KEY])
  expect(both.judge.key?.reveal()).toBe(KEY)
  const unset = judged({ typesafe_key: FIELD_KEY, judge_key_variable: 'JUDGE_KEY' }, ran(1, ''))
  expect((await ask(unset.$, unset.judge, { s: 'x' }, QUESTIONS)).kind).toBe('answered')
  expect(unset.sent).toEqual(['Bearer ' + FIELD_KEY])
  expect(unset.receipts.standing('stop_gate')).toEqual({ kind: 'running', note: null, fallbacks: [], dropped: 0 })
})

test('a variable that gives no usable key leaves the key field in use and one receipt, never its value', async () => {
  const bad = 'two words ' + KEY
  const { $, judge, receipts, sent } = judged({ typesafe_key: FIELD_KEY, judge_key_variable: 'JUDGE_KEY' }, ran(0, bad + '\n'))
  await ask($, judge, { s: 'x' }, QUESTIONS)
  await ask($, judge, { s: 'y' }, QUESTIONS)
  expect(sent).toEqual(['Bearer ' + FIELD_KEY, 'Bearer ' + FIELD_KEY])
  const note = '$JUDGE_KEY is not a usable key: use printable ASCII with no spaces, so the judge uses its key field'
  expect(receipts.standing('stop_gate')).toEqual({ kind: 'running', note: null, fallbacks: [note], dropped: 0 })
  expect(JSON.stringify(receipts.standing('stop_gate'))).not.toContain(KEY)
})

test('with neither key, the judge sends nothing and names the variable', async () => {
  const { $, judge, sent } = judged({ judge_key_variable: 'JUDGE_KEY' }, ran(1, ''))
  expect(await ask($, judge, { s: 'x' }, QUESTIONS)).toEqual({ kind: 'unavailable', reason: 'no usable TypeSafe key is set, and $JUDGE_KEY gave none' })
  expect(sent).toEqual([])
})
