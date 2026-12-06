import type { EngineInterface } from 'claude-code'
import { secret, type JudgeBackend, type Provider, type Secret } from './config'
import type { SecretKey } from './features'
import { oneLine } from './receipts'

// The judge's key can come from an environment variable that
// judge_key_variable names. $.env.get takes only a literal name, so the
// variable is read by a command: printenv, or PowerShell where printenv
// cannot start (Windows). Options come from user settings only
// (docs/spikes.md S9), so a project cannot name a variable here.

/** What the variable gave: no name set, nothing (unset or empty), a key, or why it could not be used. */
export type KeyRead =
  | { readonly kind: 'unnamed' }
  | { readonly kind: 'unset' }
  | { readonly kind: 'set'; readonly key: Secret }
  | { readonly kind: 'failed'; readonly reason: string }

/** The label of the judge key variable's key, in the outbound gate's placeholder and Secret masking's name. */
export const KEY_VARIABLE_LABEL = 'JUDGE_KEY_VARIABLE'

/**
 * Each key field's own environment variable. While the variable holds a
 * usable key, it is used in place of the field. Each name is also the label
 * of its key in the outbound gate's placeholder and Secret masking's name.
 */
export const KEY_VARIABLES: { readonly [K in SecretKey]: string } = {
  typesafe_key: 'TYPESAFE_API_KEY',
  openrouter_key: 'OPENROUTER_API_KEY',
  minimax_key: 'MINIMAX_API_KEY',
  moonshot_key: 'MOONSHOT_API_KEY',
  zai_key: 'ZAI_API_KEY',
  deepseek_key: 'DEEPSEEK_API_KEY',
}

const READ_TIMEOUT_MS = 2_000

/**
 * The variable of one load, read once. register.ts makes it from the judge
 * settings; null when no judge feature is on or no name is set.
 */
export class KeyVariable {
  readonly name: string | null
  #reading: Promise<KeyRead> | null = null
  #read: KeyRead | null

  constructor(name: string | null) {
    this.name = name
    this.#read = name === null ? { kind: 'unnamed' } : null
  }

  /** What the read gave, or null while it has not ended. */
  get read(): KeyRead | null {
    return this.#read
  }

  /** The key the variable gave, else null: unnamed, unset, unusable, or not read yet. */
  get key(): Secret | null {
    return this.#read?.kind === 'set' ? this.#read.key : null
  }

  /** Runs \`read\` the first time only; every later call gets the same answer. */
  once(read: () => Promise<KeyRead>): Promise<KeyRead> {
    if (this.#read !== null) return Promise.resolve(this.#read)
    this.#reading ??= read().then((result) => (this.#read = result))
    return this.#reading
  }
}

export type ProcessHost = { readonly process: Pick<EngineInterface['process'], 'run'> }

/** Reads the variable, once per load. It never rejects: a failure is a 'failed' read. */
export function readKeyVariable($: ProcessHost, variable: KeyVariable): Promise<KeyRead> {
  const { name } = variable
  if (name === null) return Promise.resolve({ kind: 'unnamed' })
  return variable.once(() => readValue($, name))
}

async function readValue($: ProcessHost, name: string): Promise<KeyRead> {
  let raw: string | undefined
  try {
    raw = await printenv($, name)
  } catch (error) {
    try {
      raw = await powershell($, name)
    } catch (second) {
      return { kind: 'failed', reason: '$' + name + ' could not be read: printenv ' + oneLine(error) + '; PowerShell ' + oneLine(second) }
    }
  }
  if (raw === undefined) return { kind: 'unset' }
  const parsed = secret(raw)
  if (!parsed.ok) return { kind: 'failed', reason: '$' + name + ' ' + parsed.reason }
  return parsed.value === null ? { kind: 'unset' } : { kind: 'set', key: parsed.value }
}

/** The value, or undefined when unset. Rejects when printenv cannot start or fails. */
async function printenv($: ProcessHost, name: string): Promise<string | undefined> {
  const done = await $.process.run(['printenv', name], { timeoutMs: READ_TIMEOUT_MS })
  if (done.exitCode === 1 && done.stdout === '') return undefined
  if (done.exitCode !== 0) throw new Error('exited with ' + done.exitCode)
  // printenv ends the value with one line break.
  return done.stdout.replace(/\r?\n$/, '')
}

/** The value, or undefined when unset or empty. The name is checked (config.ts), so it can sit in the command. */
async function powershell($: ProcessHost, name: string): Promise<string | undefined> {
  const command = "[Console]::Out.Write([Environment]::GetEnvironmentVariable('" + name + "'))"
  const done = await $.process.run(['powershell', '-NoProfile', '-NonInteractive', '-Command', command], { timeoutMs: READ_TIMEOUT_MS })
  if (done.exitCode !== 0) throw new Error('exited with ' + done.exitCode)
  return done.stdout === '' ? undefined : done.stdout
}

/** One variable a key may come from, and the label its key is masked under. */
export type LabelledVariable = { readonly label: string; readonly variable: KeyVariable }

/**
 * The environment variables of one load: the own variable of each key field
 * in use, and the judge key variable. register.ts makes it (envKeysFor).
 */
export class EnvKeys {
  readonly judge: KeyVariable
  readonly #fields: ReadonlyMap<SecretKey, KeyVariable>

  constructor(fields: readonly SecretKey[], judgeName: string | null) {
    this.judge = new KeyVariable(judgeName)
    this.#fields = new Map(fields.map((field) => [field, new KeyVariable(KEY_VARIABLES[field])]))
  }

  /** The variable of a key field in use, else null. */
  variable(field: SecretKey): KeyVariable | null {
    return this.#fields.get(field) ?? null
  }

  /** The key a field's own variable gave, else null. */
  key(field: SecretKey): Secret | null {
    return this.#fields.get(field)?.key ?? null
  }

  /** Every variable with a name, with its label. */
  get all(): readonly LabelledVariable[] {
    const fields = [...this.#fields.values()].map((variable) => ({ label: variable.name ?? '', variable }))
    return this.judge.name === null ? fields : [...fields, { label: KEY_VARIABLE_LABEL, variable: this.judge }]
  }
}

/** Reads every variable, once per load. It never rejects. */
export async function readEnvKeys($: ProcessHost, env: EnvKeys): Promise<void> {
  await Promise.all(env.all.map(({ variable }) => readKeyVariable($, variable)))
}

/** The key field each provider route uses. */
export const ROUTE_KEY_FIELDS: { readonly [P in Provider]: SecretKey } = {
  minimax: 'minimax_key',
  moonshot: 'moonshot_key',
  zai: 'zai_key',
  deepseek: 'deepseek_key',
  openrouter: 'openrouter_key',
}

/** The key field the judge uses on each backend. */
export const JUDGE_KEY_FIELDS: { readonly [B in JudgeBackend]: SecretKey } = { typesafe: 'typesafe_key', openrouter: 'openrouter_key' }
