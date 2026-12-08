import type { HttpInit, HttpResponse, ProcessRunResult } from 'claude-code'
import { expect, test } from 'claude-code/testing'
import { parse } from '../hooks/core/config'
import { ask, judgeFor, judgeSettings, type Host } from '../hooks/core/judge'
import { EnvKeys, JUDGE_KEY_FIELDS, KeyVariable, readEnvKeys, readKeyVariable, type ProcessHost } from '../hooks/core/key-variable'
import { Receipts } from '../hooks/core/receipts'
import { Outbound } from '../hooks/core/outbound'
import { withEnvKeys } from '../hooks/features/secret-masking.lib'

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
test('key_variables approves only the six key variables, by name, and refuses any other', () => {
  expect(parse({ key_variables: ' TYPESAFE_API_KEY,ZAI_API_KEY  TYPESAFE_API_KEY ' }).approvedKeyVariables).toEqual(['typesafe_key', 'zai_key'])
  expect(parse({}).approvedKeyVariables).toEqual([])
  const bad = parse({ key_variables: 'TYPESAFE_API_KEY, HOME' })
  expect(bad.approvedKeyVariables).toEqual([])
  expect(bad.issues.map((issue) => issue.key)).toEqual(['key_variables'])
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

/** A host whose printenv answers from `values`: a name not in it is unset. */
function envHost(values: Readonly<Record<string, string>>): { readonly $: ProcessHost; readonly names: string[] } {
  const names: string[] = []
  return {
    names,
    $: {
      process: {
        run: async (argv) => {
          const name = argv[1] ?? ''
          names.push(name)
          const value = values[name]
          return value === undefined ? ran(1, '') : ran(0, value + '\n')
        },
      },
    },
  }
}

test("the outbound gate and Secret masking take each variable's key as an own key once it is read", async () => {
  const env = new EnvKeys(['typesafe_key', 'minimax_key'], 'JUDGE_KEY')
  const outbound = new Outbound({}, env)
  const minimax = fakeKey('mm.')
  expect(outbound.redact('key ' + KEY)).toBe('key ' + KEY)
  await readEnvKeys(envHost({ JUDGE_KEY: KEY, MINIMAX_API_KEY: minimax }).$, env)
  expect(outbound.redact('key ' + KEY + '.')).toBe('key ' + redacted('JUDGE_KEY_VARIABLE') + '.')
  expect(outbound.redact(minimax)).toBe(redacted('MINIMAX_API_KEY'))
  const own = [{ label: 'TYPESAFE_KEY', value: 'short' }]
  expect(withEnvKeys(own, env.all)).toEqual([{ label: 'MINIMAX_API_KEY', value: minimax }, { label: 'JUDGE_KEY_VARIABLE', value: KEY }, ...own].sort((a, b) => b.value.length - a.value.length))
  expect(withEnvKeys(own, new EnvKeys(['typesafe_key'], null).all)).toBe(own)
})

test('only the key fields in use have their variables read, each once per load', async () => {
  const env = new EnvKeys(['typesafe_key', 'zai_key'], null)
  const { $, names } = envHost({})
  await readEnvKeys($, env)
  await readEnvKeys($, env)
  expect(names.sort()).toEqual(['TYPESAFE_API_KEY', 'ZAI_API_KEY'])
  expect(env.variable('deepseek_key')).toBeNull()
  expect(env.key('typesafe_key')).toBeNull()
})

// --- The judge with its variables.

const QUESTIONS = { q: { type: 'noul', instructions: 'Is it x?' } } as const
const answered = (): HttpResponse => ({ status: 200, ok: true, headers: {}, text: JSON.stringify({ answers: { q: { type: 'noul', noul: 0.1 } }, model: 'jev-1.14.0' }) })

/** One judge with the options and the environment, the receipts, and each Authorization header it sent. */
function judged(options: Record<string, unknown>, values: Readonly<Record<string, string>>) {
  const { config } = parse({ stop_gate: true, ...options })
  const settings = judgeSettings(config)
  const env = new EnvKeys(settings === null ? [] : [JUDGE_KEY_FIELDS[settings.backend]], settings?.keyVariable ?? null)
  const receipts = new Receipts()
  const judge = judgeFor(config, env, new Outbound(options, env), receipts)
  if (judge === null) throw new Error('no judge')
  const sent: string[] = []
  const $: Host = {
    ...envHost(values).$,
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

test('the judge key variable wins, then the backend\'s own variable, then the key field', async () => {
  const own = fakeKey('ts3.')
  const cases: [Record<string, string>, string][] = [
    [{ JUDGE_KEY: KEY, TYPESAFE_API_KEY: own }, KEY],
    [{ TYPESAFE_API_KEY: own }, own],
    [{}, FIELD_KEY],
  ]
  for (const [values, expected] of cases) {
    const { $, judge, sent, receipts } = judged({ typesafe_key: FIELD_KEY, judge_key_variable: 'JUDGE_KEY' }, values)
    expect((await ask($, judge, { s: 'x' }, QUESTIONS)).kind).toBe('answered')
    expect(sent).toEqual(['Bearer ' + expected])
    expect(receipts.standing('stop_gate')).toEqual({ kind: 'running', note: null, fallbacks: [], dropped: 0 })
  }
})

test('the openrouter backend reads OPENROUTER_API_KEY, never TYPESAFE_API_KEY', async () => {
  const own = fakeKey('or.')
  const { $, judge, sent } = judged({ judge_backend: 'openrouter' }, { TYPESAFE_API_KEY: KEY, OPENROUTER_API_KEY: own })
  await ask($, judge, { s: 'x' }, QUESTIONS)
  expect(sent).toEqual(['Bearer ' + own])
})

test('a variable that gives no usable key leaves the key field in use and one receipt, never its value', async () => {
  const bad = 'two words ' + KEY
  const { $, judge, receipts, sent } = judged({ typesafe_key: FIELD_KEY, judge_key_variable: 'JUDGE_KEY' }, { JUDGE_KEY: bad })
  await ask($, judge, { s: 'x' }, QUESTIONS)
  await ask($, judge, { s: 'y' }, QUESTIONS)
  expect(sent).toEqual(['Bearer ' + FIELD_KEY, 'Bearer ' + FIELD_KEY])
  const note = '$JUDGE_KEY is not a usable key: use printable ASCII with no spaces, so the judge uses its key field'
  expect(receipts.standing('stop_gate')).toEqual({ kind: 'running', note: null, fallbacks: [note], dropped: 0 })
  expect(JSON.stringify(receipts.standing('stop_gate'))).not.toContain(KEY)
})

test('with no key, the judge sends nothing and says how to set one', async () => {
  const named = judged({ judge_key_variable: 'JUDGE_KEY' }, {})
  expect(await ask(named.$, named.judge, { s: 'x' }, QUESTIONS)).toEqual({
    kind: 'unavailable',
    reason: 'no usable TypeSafe key is set, and $JUDGE_KEY gave none; run /modpack keys, or set TYPESAFE_API_KEY',
  })
  expect(named.sent).toEqual([])
  const plain = judged({}, {})
  expect(await ask(plain.$, plain.judge, { s: 'x' }, QUESTIONS)).toEqual({ kind: 'unavailable', reason: 'no usable TypeSafe key is set; run /modpack keys, or set TYPESAFE_API_KEY' })
})
