import type { ApiContentBlock, On, SessionAppendInput, ToolCallInput } from 'claude-code'
import { expect, mock, test, type Engine } from 'claude-code/testing'
import { RE2JS } from '../hooks/vendor/re2js/index.js'
import { parse } from '../hooks/core/config'
import type { Enabled } from '../hooks/core/install'
import { Outbound } from '../hooks/core/outbound'
import { installSecretMasking } from '../hooks/features/secret-masking'
import {
  Masker,
  cutRecords,
  detectors,
  findsSecret,
  hmacSha256,
  keyFromStore,
  keyRecord,
  maskBlocks,
  placeholder,
  recordHoldsSecret,
  restoreCall,
  sha256,
  tagOf,
  withheldBlocks,
  type RestoredCall,
} from '../hooks/features/secret-masking.lib'

// Every fixture is joined from parts, so a secret scan of this folder flags nothing.
const BODY = 'Ab3dEf6hIj9kLm2nOp5qRs8tUv1wXy4z'
const AWS_KEY = 'AKIA' + 'Q7ZK3M9TXW2PLR4V'
const OPENAI_KEY = 'sk-' + 'proj-' + 'Zy9xW8vU7tS6rQ5pO4nM3lK2jI1h'
const OWN_KEY = 'ts1.' + BODY + '#!~'
const KEY = Uint8Array.from({ length: 32 }, (_, index) => index)
const OTHER_KEY = Uint8Array.from({ length: 32 }, (_, index) => 255 - index)
const STORE_KEY = 'secret-masking-key'
const GRAMMAR = /⟦SECRET:(?:[A-Z0-9_]{1,32}:)?(?:[A-Z0-9]{12}|REDACTED)⟧/g
const SHELL_META = '$`"\'\\|&;<>()[]{}*?!~#=%^ \t\n'

const hex = (bytes: Uint8Array): string => Array.from(bytes, (byte) => byte.toString(16).padStart(2, '0')).join('')
const utf8 = (text: string): Uint8Array => new TextEncoder().encode(text)
const awsPlaceholder = (key: Uint8Array = KEY): string => placeholder('AWS_ACCESS_KEY', tagOf(key, AWS_KEY))
const ID = 'toolu_01'

function settingsOf(options: Readonly<Record<string, unknown>> = {}): Enabled<'secret_masking'> {
  const { config, issues } = parse({ secret_masking: true, ...options })
  if (issues.length > 0 || !config.secret_masking.enabled) throw new Error('bad test options: ' + JSON.stringify(issues))
  return config.secret_masking
}

function maskerOf(options: Readonly<Record<string, unknown>> = {}, key: Uint8Array = KEY): Masker {
  const settings = settingsOf(options)
  return new Masker(key, detectors(options, settings.extraPatterns), settings)
}

test('SHA-256 and HMAC-SHA256 match reference vectors, and the tag matches omp2', () => {
  const digests: readonly (readonly [string, string])[] = [
    ['', 'e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855'],
    ['abc', 'ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad'],
    ['abcdbcdecdefdefgefghfghighijhijkijkljklmklmnlmnomnopnopq', '248d6a61d20638b8e5c026930c3e6039a33ce45964ff2167f6ecedd419db06c1'],
    ['a'.repeat(55), '9f4390f8d30c2dd92ec9f095b65e2b9ae9b0a925a5258e241c9f1e910f734318'],
    ['a'.repeat(56), 'b35439a4ac6f0948b6d6f9e3c6af0f5f590ce20f1bde7090ef7970686ec6738a'],
    ['a'.repeat(63), '7d3e74a05d7db15bce4ad9ec0658ea98e3f06eeecf16b4c6fff2da457ddc2f34'],
    ['a'.repeat(64), 'ffe054fe7ae0cb6dc65c3af9b61d5209f439851db43d0ba5997337df154668eb'],
    ['a'.repeat(65), '635361c48bb9eab14198e76ea8ab7f1a41685d6ad62aa9146d301d4f17eb0ae0'],
    ['a'.repeat(1000), '41edece42d63e8d9bf515a9ba6932e1c20cbc9f5a5d134645adb5db1b9737ea3'],
  ]
  for (const [text, digest] of digests) expect(hex(sha256(utf8(text)))).toBe(digest)
  // RFC 4231 cases 2 and 6, and a 64-byte key over multi-byte text.
  expect(hex(hmacSha256(utf8('Jefe'), utf8('what do ya want for nothing?')))).toBe('5bdcc146bf60754e6a042426089575c75a003f089d2739839dec58b964ec3843')
  expect(hex(hmacSha256(new Uint8Array(131).fill(0xaa), utf8('Test Using Larger Than Block-Size Key - Hash Key First')))).toBe(
    '60e431591ee0b67f0d8a26aacbf5b77f8e0bc6213728c5140546040f0ee37f54',
  )
  expect(hex(hmacSha256(new Uint8Array(64).fill(7), utf8('é한😀')))).toBe('2b69e38748db437bc49d9a057d78e2df8b19411172a67c93adb7096506b01663')
  // omp2 crates/secrets/src/placeholder.rs, test placeholder_round_trip_matches_pi_grammar.
  expect(tagOf(utf8('A'.repeat(43)), 'TokenValue123')).toBe('XEBY1T87ILH2')
})

test('a secret becomes ⟦SECRET:LABEL:TAG⟧, or ⟦SECRET:TAG⟧ with labels off, with the same tag', () => {
  const tag = tagOf(KEY, AWS_KEY)
  expect(tag).toMatch(/^[A-Z0-9]{12}$/)
  expect(maskerOf().mask('id=' + AWS_KEY + '\n')).toBe('id=⟦SECRET:AWS_ACCESS_KEY:' + tag + '⟧\n')
  expect(maskerOf({ secret_masking_show_labels: false }).mask('id=' + AWS_KEY)).toBe('id=⟦SECRET:' + tag + '⟧')
})

test("the pack's own keys, the gate's formats and extra patterns are masked; short matches and placeholders are not", () => {
  const masker = maskerOf({
    typesafe_key: ' ' + OWN_KEY + '\n',
    deepseek_key: BODY,
    secret_masking_extra_patterns: 'pw-[a-z]{4,} [A-Z0-9]{12}',
  })
  const ph = (label: string, value: string): string => placeholder(label, tagOf(KEY, value))
  const known = ph('AWS_ACCESS_KEY', AWS_KEY)
  const redacted = placeholder('API_KEY', 'REDACTED')
  const text = [OWN_KEY, BODY, AWS_KEY, OPENAI_KEY, 'pw-abcdefgh', 'pw-abcd', 'ZZZZZZZZ1234', redacted, known].join(' | ')
  expect(masker.mask(text)).toBe(
    [
      ph('TYPESAFE_KEY', OWN_KEY),
      ph('DEEPSEEK_KEY', BODY),
      known,
      ph('API_KEY', OPENAI_KEY),
      ph('PATTERN_1', 'pw-abcdefgh'),
      'pw-abcd',
      ph('PATTERN_2', 'ZZZZZZZZ1234'),
      redacted,
      known,
    ].join(' | '),
  )
})

test('masking is deterministic per key and idempotent, and a repeated value keeps its placeholder', () => {
  const text = 'a ' + AWS_KEY + ' b ' + OPENAI_KEY + ' c ' + AWS_KEY
  const once = maskerOf().mask(text)
  expect(maskerOf().mask(text)).toBe(once)
  expect(maskerOf().mask(once)).toBe(once)
  expect(once.split(awsPlaceholder()).length).toBe(3)
  expect(maskerOf({}, OTHER_KEY).mask(text)).not.toBe(once)
})

test('values go back into the command and file content, never into a path; an unknown placeholder or a redaction refuses', () => {
  const masker = maskerOf()
  const ph = masker.mask(AWS_KEY)
  const restored = (call: RestoredCall): RestoredCall | string => {
    const result = restoreCall(call, masker)
    return result.kind === 'restored' ? result.call : result.reason
  }
  expect(restored({ tool: 'Bash', tool_use_id: ID, command: "echo '" + ph + "'", description: ph })).toEqual({
    tool: 'Bash',
    tool_use_id: ID,
    command: "echo '" + AWS_KEY + "'",
    description: ph,
  })
  expect(restored({ tool: 'Edit', tool_use_id: ID, file_path: '/w/' + ph, old_string: 'k=' + ph, new_string: ph + ph })).toEqual({
    tool: 'Edit',
    tool_use_id: ID,
    file_path: '/w/' + ph,
    old_string: 'k=' + AWS_KEY,
    new_string: AWS_KEY + AWS_KEY,
  })
  expect(restored({ tool: 'Write', tool_use_id: ID, file_path: '/w/' + ph, content: ph })).toEqual({ tool: 'Write', tool_use_id: ID, file_path: '/w/' + ph, content: AWS_KEY })
  expect(restored({ tool: 'NotebookEdit', tool_use_id: ID, notebook_path: '/w/' + ph + '.ipynb', new_source: 'x = "' + ph + '"' })).toEqual({
    tool: 'NotebookEdit',
    tool_use_id: ID,
    notebook_path: '/w/' + ph + '.ipynb',
    new_source: 'x = "' + AWS_KEY + '"',
  })
  const unknown = placeholder('AWS_ACCESS_KEY', 'ZZZZZZZZZZZZ')
  const redacted = placeholder('API_KEY', 'REDACTED')
  expect(restored({ tool: 'Write', tool_use_id: ID, file_path: '/w/a', content: ph + unknown + redacted })).toBe(
    'Secret masking refused this call. ' +
      unknown +
      ' has no value in this session, as after a restart or a reload. Read the secret from its source again to get a placeholder that works. ' +
      redacted +
      ' is a redaction and stands for no value.',
  )
  expect(restored({ tool: 'Bash', tool_use_id: ID, command: 'cat /etc/hostname' })).toEqual({ tool: 'Bash', tool_use_id: ID, command: 'cat /etc/hostname' })
})

test('rows: text blocks and tool result text are masked, other blocks pass, and an unchanged row comes back as null', () => {
  const masker = maskerOf()
  const ph = awsPlaceholder()
  const image = { type: 'image', source: { type: 'base64', media_type: 'image/png', data: 'iVBORw0KGgo=' } }
  const blocks: ApiContentBlock[] = [
    { type: 'text', text: 'k ' + AWS_KEY, cache_control: { type: 'ephemeral' } },
    { type: 'tool_result', tool_use_id: 't1', content: AWS_KEY, is_error: false },
    { type: 'tool_result', tool_use_id: 't2', content: [{ type: 'text', text: AWS_KEY }, image] },
    { type: 'tool_use', id: 't3', name: 'Bash', input: { command: AWS_KEY } },
    { type: 'thinking', thinking: AWS_KEY, signature: 'sig' },
    image,
  ]
  expect(maskBlocks(blocks, (text) => masker.mask(text))).toEqual([
    { type: 'text', text: 'k ' + ph, cache_control: { type: 'ephemeral' } },
    { type: 'tool_result', tool_use_id: 't1', content: ph, is_error: false },
    { type: 'tool_result', tool_use_id: 't2', content: [{ type: 'text', text: ph }, image] },
    ...blocks.slice(3),
  ])
  expect(maskBlocks([{ type: 'text', text: 'nothing here' }, ...blocks.slice(3)], (text) => masker.mask(text))).toBe(null)
  const notice = '[cc-modpack withheld this text: secret masking failed on it]'
  expect(withheldBlocks(blocks)).toEqual([
    { type: 'text', text: notice, cache_control: { type: 'ephemeral' } },
    { type: 'tool_result', tool_use_id: 't1', content: notice, is_error: false },
    { type: 'tool_result', tool_use_id: 't2', content: [{ type: 'text', text: notice }, image] },
    ...blocks.slice(3),
  ])
})

test('a record holds a secret when any text in it would be masked, and a cut row gets a note on each marked result', () => {
  const found = detectors({}, settingsOf().extraPatterns)
  expect(findsSecret('id ' + AWS_KEY, found, 8)).toBe(true)
  expect(findsSecret('id ' + awsPlaceholder() + ' ' + placeholder('API_KEY', 'REDACTED'), found, 8)).toBe(false)
  expect(findsSecret('id ' + AWS_KEY, found, 21)).toBe(false)
  const edit = { filePath: '/w/a.env', originalFile: 'MODE=dev\nKEY=' + AWS_KEY + '\n', structuredPatch: [{ lines: ['-MODE=dev', '+MODE=prod'] }] }
  expect(recordHoldsSecret(edit, found, 8)).toBe(true)
  expect(recordHoldsSecret({ ...edit, originalFile: 'MODE=dev\n' }, found, 8)).toBe(false)
  expect(recordHoldsSecret([1, null, { deep: [AWS_KEY] }], found, 8)).toBe(true)
  const note = '[cc-modpack secret masking cut the stored record of this result, which held a secret]'
  const blocks: ApiContentBlock[] = [
    { type: 'tool_result', tool_use_id: 'a', content: 'The file has been updated.' },
    { type: 'tool_result', tool_use_id: 'b', content: [{ type: 'text', text: 'done' }] },
    { type: 'tool_result', tool_use_id: 'c', content: 'untouched' },
  ]
  expect(cutRecords(blocks, new Set(['a', 'b']))).toEqual([
    { type: 'tool_result', tool_use_id: 'a', content: 'The file has been updated.\n' + note },
    { type: 'tool_result', tool_use_id: 'b', content: [{ type: 'text', text: 'done' }, { type: 'text', text: note }] },
    blocks[2],
  ])
  expect(cutRecords(blocks, new Set(['z']))).toBe(null)
})

test('the key record parses by its version, and a value of any other form reads as none', () => {
  expect(keyRecord(KEY)).toEqual({ version: 1, key: hex(KEY) })
  expect(hex(keyFromStore(keyRecord(KEY)) ?? new Uint8Array())).toBe(hex(KEY))
  for (const value of [undefined, null, 'x', { key: hex(KEY) }, { version: 2, key: hex(KEY) }, { version: 1, key: hex(KEY).toUpperCase() }, { version: 1, key: hex(KEY).slice(2) }]) {
    expect(keyFromStore(value)).toBe(null)
  }
})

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

function pick<T>(rand: () => number, items: readonly T[]): T {
  const item = items[Math.floor(rand() * items.length)]
  if (item === undefined) throw new Error('pick from an empty list')
  return item
}

const UPPER = 'ABCDEFGHIJKLMNOPQRSTUVWXYZ0123456789'
const ALNUM = UPPER + 'abcdefghijklmnopqrstuvwxyz'
const OTHER = ' \t\n\r.,;:=-_/+~"\'`$(){}[]<>|&*?!#%^⟦⟧é한😀\\'
const TRICKY: readonly string[] = [
  'Bearer ', 'sk-', 'sk-ant-', 'ghp_', 'github_pat_', 'AKIA', 'pw-', '\\n', '\r\n', '$$', '$(', '`',
  '-----BEGIN RSA PRIVATE ' + 'KEY-----', '-----END PRIVATE ' + 'KEY-----', '⟦', '⟧', '⟦SECRET:', 'SECRET:AWS_ACCESS_KEY:', '==\n',
]

type Planted = { readonly text: string; readonly secret: string }

function plant(rand: () => number, ownKey: string): readonly Planted[] {
  const int = (min: number, max: number): number => min + Math.floor(rand() * (max - min + 1))
  const run = (chars: string, min: number, max: number): string => {
    let text = ''
    for (let i = int(min, max); i > 0; i -= 1) text += chars.charAt(Math.floor(rand() * chars.length))
    return text
  }
  const whole = (text: string): Planted => ({ text, secret: text })
  const token = run(ALNUM + '_.~+/-', 16, 60) + '='.repeat(int(0, 2))
  const lines = run(ALNUM + '+/', 16, 64) + '\n' + run(ALNUM + '+/', 4, 64) + '=\n'
  return [
    whole(pick(rand, ['AKIA', 'ASIA', 'ABIA', 'ACCA', 'A3TX']) + run(UPPER, 16, 16)),
    whole('sk-' + 'ant-api03-' + run(ALNUM + '_-', 40, 80)),
    whole('sk-' + run(ALNUM + '_-', 20, 60)),
    whole('gh' + pick(rand, ['p', 'o', 'u', 's', 'r']) + '_' + run(ALNUM, 36, 40)),
    whole('github' + '_pat_' + run(ALNUM + '_', 22, 60)),
    whole('pw-' + run('abcdefghijklmnopqrstuvwxyz', 10, 20)),
    whole(ownKey),
    { text: 'Bearer ' + token, secret: token },
    { text: '-----BEGIN RSA PRIVATE ' + 'KEY-----\n' + lines + '-----END RSA PRIVATE KEY-----', secret: lines },
  ]
}

function ownKeyOf(rand: () => number): string {
  let key = ''
  for (let length = 12 + Math.floor(rand() * 30); key.length < length; ) key += pick(rand, [...ALNUM, ...'$`"\'\\|&;<>(){}*?!#%^~'])
  return key
}

test(
  'property: mask then restore is the identity on allowed fields, no planted secret survives, paths stay masked, an unknown placeholder refuses, and placeholders are shell-inert',
  { timeoutMs: 60_000 },
  () => {
    const seed = 0x5ec7e75
    const rand = generator(seed)
    const failures: string[] = []
    let cases = 0
    for (let index = 0; index < 300 && failures.length < 10; index += 1) {
      const ownKey = ownKeyOf(rand)
      const options = { typesafe_key: ownKey, secret_masking_extra_patterns: 'pw-[a-z]{8,}' }
      const planted: Planted[] = []
      let text = ''
      for (let parts = 1 + Math.floor(rand() * 10); parts > 0; parts -= 1) {
        const roll = rand()
        if (roll < 0.4) {
          const item = pick(rand, plant(rand, ownKey))
          planted.push(item)
          text += pick(rand, [' ', '\n', '"', "'", '=', ':', '(', '\\n']) + item.text + pick(rand, [' ', '\n', '"', "'", ';', ')'])
        } else if (roll < 0.7) text += pick(rand, TRICKY)
        else text += pick(rand, [...ALNUM, ...OTHER])
      }
      if (new RegExp(GRAMMAR).test(text)) continue
      cases += 1
      const where = 'seed ' + seed + ' case ' + index + ': '
      const masker = maskerOf(options)
      const masked = masker.mask(text)
      if (maskerOf(options).mask(text) !== masked) failures.push(where + 'two maskers with one key disagree')
      if (masker.mask(masked) !== masked) failures.push(where + 'masking a masked text changed it')
      for (const { secret } of planted) {
        for (let at = 0; at + 12 <= secret.length; at += 1) {
          if (!masked.includes(secret.slice(at, at + 12))) continue
          failures.push(where + 'part of a planted secret survived: ' + JSON.stringify(secret.slice(0, 6)) + '…')
          break
        }
      }
      for (const found of masked.matchAll(GRAMMAR)) {
        const token = found[0]
        if (!/^⟦SECRET:[A-Z0-9_:]+⟧$/.test(token) || [...SHELL_META].some((char) => token.includes(char))) failures.push(where + 'not shell-inert: ' + token)
      }
      const path = '/w/' + masked
      const calls: readonly (readonly [RestoredCall, RestoredCall])[] = [
        [{ tool: 'Bash', tool_use_id: ID, command: masked }, { tool: 'Bash', tool_use_id: ID, command: text }],
        [
          { tool: 'Edit', tool_use_id: ID, file_path: path, old_string: masked, new_string: masked + 'x' },
          { tool: 'Edit', tool_use_id: ID, file_path: path, old_string: text, new_string: text + 'x' },
        ],
        [{ tool: 'Write', tool_use_id: ID, file_path: path, content: masked }, { tool: 'Write', tool_use_id: ID, file_path: path, content: text }],
        [{ tool: 'NotebookEdit', tool_use_id: ID, notebook_path: path, new_source: masked }, { tool: 'NotebookEdit', tool_use_id: ID, notebook_path: path, new_source: text }],
      ]
      for (const [call, expected] of calls) {
        const result = restoreCall(call, masker)
        if (result.kind !== 'restored') failures.push(where + call.tool + ' refused: ' + result.reason)
        else if (JSON.stringify(result.call) !== JSON.stringify(expected)) failures.push(where + call.tool + ' did not come back as the original')
      }
      const unknown = placeholder(pick(rand, ['AWS_ACCESS_KEY', 'PATTERN_1']), 'ZZZZZZZZZZZZ')
      if (restoreCall({ tool: 'Bash', tool_use_id: ID, command: masked + unknown }, masker).kind !== 'refused') failures.push(where + 'an unknown placeholder was not refused')
    }
    expect(failures).toEqual([])
    expect(cases).toBeGreaterThan(250)
  },
)

test("property: the masker finds what the outbound gate's formats find, and the gate finds nothing left in masked text", { timeoutMs: 60_000 }, () => {
  // Texts hold no placeholder of their own: a cut-short key block runs over one
  // in the gate, while the masker stops at it.
  const seed = 0x0b0e2026
  const rand = generator(seed)
  const gate = new Outbound({})
  const masker = maskerOf()
  const failures: string[] = []
  for (let index = 0; index < 300 && failures.length < 10; index += 1) {
    let text = ''
    for (let parts = Math.floor(rand() * 12); parts > 0; parts -= 1) {
      const roll = rand()
      if (roll < 0.3) text += pick(rand, plant(rand, 'unused-own-key')).text
      else if (roll < 0.6) text += pick(rand, TRICKY)
      else text += pick(rand, [...ALNUM, ...OTHER])
      if (rand() < 0.5) text += pick(rand, ['', ' ', '\n', '-', '_', '.'])
    }
    if (new RegExp(GRAMMAR).test(text)) continue
    const masked = masker.mask(text)
    const asRedacted = masked.replace(/(⟦SECRET:[A-Z0-9_]+:)[A-Z0-9]{12}⟧/g, (_, head: string) => head + 'REDACTED⟧')
    if (asRedacted !== gate.redact(text)) failures.push('seed ' + seed + ' case ' + index + ': ' + JSON.stringify(text))
    if (gate.redact(masked) !== masked) failures.push('seed ' + seed + ' case ' + index + ': the gate changed masked text')
  }
  expect(failures).toEqual([])
})

// The kit's $ takes each event's whole input.
const row = (door: SessionAppendInput['door'], text: string, uuid: string): SessionAppendInput =>
  door === 'tool-result'
    ? {
        message: { type: 'user', role: 'user', content: [{ type: 'tool_result', tool_use_id: 'toolu_' + uuid, content: text }] },
        door,
        origin: { kind: 'tool', tool: 'Bash' },
        uuid,
      }
    : { message: { type: 'user', role: 'user', content: [{ type: 'text', text }] }, door, origin: { kind: 'engine' }, uuid }

const run = ($: Engine, command: string) =>
  $.command.run({ command, args: '', origin: { kind: 'composer' }, presentation: { isFullscreen: false, columns: 100 } })

/** The engine beneath the pack: each tool call that reaches it is kept and answered. */
function bottom(on: On): ToolCallInput[] {
  const ran: ToolCallInput[] = []
  on('tool.call', ($$, e) => {
    ran.push(e)
    return { result: { stdout: 'ok', stderr: '', interrupted: false } }
  })
  return ran
}

/** Keeps the plugin's $.store writes. */
function storeWrites(on: On): unknown[] {
  const writes: unknown[] = []
  on('store.set', { key: STORE_KEY }, ($$, e, next) => {
    writes.push(e.value)
    return next(e)
  })
  return writes
}

/** Counts the plugin's $.store reads by key. */
function storeReads(on: On): string[] {
  const reads: string[] = []
  on('store.get', { key: STORE_KEY }, ($$, e, next) => {
    reads.push(e.key)
    return next(e)
  })
  return reads
}

const placeholdersIn = (value: unknown): readonly string[] => [...JSON.stringify(value).matchAll(GRAMMAR)].map((found) => found[0])
const commandOf = (call: ToolCallInput | undefined): string | undefined => (call?.tool === 'Bash' ? call.command : undefined)
const UNKNOWN = placeholder('AWS_ACCESS_KEY', 'ZZZZZZZZZZZZ')
const REFUSED_UNKNOWN =
  'Secret masking refused this call. ' +
  UNKNOWN +
  ' has no value in this session, as after a restart or a reload. Read the secret from its source again to get a placeholder that works.'

test('off: no row is masked and a placeholder reaches the tool as it is', async ($, on) => {
  mock.store(on)
  mock.session(on)
  const ran = bottom(on)
  expect(JSON.stringify(await $.session.append(row('tool-result', 'cat: ' + AWS_KEY, 'r1')))).toContain(AWS_KEY)
  await $.tool.call({ tool: 'Bash', command: 'echo ' + UNKNOWN })
  expect(commandOf(ran[0])).toBe('echo ' + UNKNOWN)
})

test(
  'on: rows by each named door are masked, a response row is not, and an echo of the placeholder runs with the real value',
  { options: { secret_masking: true } },
  async ($, on) => {
    mock.store(on)
    const session = mock.session(on)
    const ran = bottom(on)
    const stored = await $.session.append(row('tool-result', 'cat: ' + AWS_KEY, 'r1'))
    const ph = placeholdersIn(stored)[0] ?? 'none'
    expect(JSON.stringify(stored)).not.toContain(AWS_KEY)
    expect(ph).toMatch(/^⟦SECRET:AWS_ACCESS_KEY:[A-Z0-9]{12}⟧$/)
    for (const door of ['prompt', 'attachment', 'hook-context', 'compaction'] as const) {
      expect(placeholdersIn(await $.session.append(row(door, 'key ' + AWS_KEY, door)))).toEqual([ph])
    }
    const response = await $.session.append({
      message: { type: 'assistant', role: 'assistant', content: [{ type: 'text', text: 'an example key: ' + AWS_KEY }] },
      door: 'response',
      origin: { kind: 'model', model: 'claude' },
      uuid: 'm1',
    })
    expect(JSON.stringify(response)).toContain(AWS_KEY)
    expect(session.appended().filter((appended) => JSON.stringify(appended).includes(AWS_KEY)).map((appended) => appended.door)).toEqual(['response'])

    expect((await $.tool.call({ tool: 'Bash', command: "echo '" + ph + "'" })).deny).toBe(undefined)
    expect(commandOf(ran[0])).toBe("echo '" + AWS_KEY + "'")
  },
)

test(
  'on: an unknown placeholder or a redaction refuses the call, a path keeps its placeholder, and a call with none reads no key',
  { options: { secret_masking: true } },
  async ($, on) => {
    const reads = storeReads(on)
    mock.store(on)
    mock.session(on)
    const ran = bottom(on)
    await $.tool.call({ tool: 'Bash', command: 'ls -la' })
    expect(reads).toEqual([])
    const ph = placeholdersIn(await $.session.append(row('tool-result', AWS_KEY, 'r1')))[0] ?? 'none'
    expect(reads).toEqual([STORE_KEY])
    expect((await $.tool.call({ tool: 'Bash', command: 'echo ' + ph + ' ' + UNKNOWN })).deny).toBe(REFUSED_UNKNOWN)
    const redacted = placeholder('API_KEY', 'REDACTED')
    expect((await $.tool.call({ tool: 'Write', file_path: '/w/a', content: redacted })).deny).toBe(
      'Secret masking refused this call. ' + redacted + ' is a redaction and stands for no value.',
    )
    expect((await $.tool.call({ tool: 'Edit', file_path: '/w/' + ph, old_string: ph, new_string: 'x' + ph })).deny).toBe(undefined)
    expect(ran.length).toBe(2)
    const edit = ran[1]
    expect(edit?.tool === 'Edit' && [edit.file_path, edit.old_string, edit.new_string]).toEqual(['/w/' + ph, AWS_KEY, 'x' + AWS_KEY])
  },
)

test('on: a key in $.store gives the tags', { options: { secret_masking: true } }, async ($, on) => {
  mock.store(on, { [STORE_KEY]: keyRecord(KEY) })
  mock.session(on)
  expect(placeholdersIn(await $.session.append(row('tool-result', AWS_KEY, 'r1')))).toEqual([awsPlaceholder(KEY)])
})

test('on: with no key in $.store one is made, saved and used', { options: { secret_masking: true } }, async ($, on) => {
  const writes = storeWrites(on)
  mock.store(on)
  mock.session(on)
  const masked = placeholdersIn(await $.session.append(row('tool-result', AWS_KEY, 'r1')))
  expect(writes.length).toBe(1)
  const saved = keyFromStore(writes[0])
  expect(saved === null ? 'no key saved' : masked).toEqual([awsPlaceholder(saved ?? KEY)])
})

test(
  'on: a stored key of another form is left alone, and a key of its own still masks, with a receipt in /modpack',
  { options: { secret_masking: true } },
  async ($, on) => {
    const future = { version: 2, key: 'a later form' }
    const writes = storeWrites(on)
    mock.store(on, { [STORE_KEY]: future })
    mock.session(on)
    mock.env(on, {})
    on('settings.read', () => ({ value: {} }))
    const stored = await $.session.append(row('tool-result', AWS_KEY, 'r1'))
    expect(JSON.stringify(stored)).not.toContain(AWS_KEY)
    expect(writes).toEqual([])
    expect((await run($, 'modpack')).text ?? '').toMatch(
      /Secret masking +on, fell back: the stored placeholder key has a form this version cannot read, so this load uses a key of its own\n/,
    )
  },
)

test('on: a store that fails leaves a key of its own and a receipt, and rows are still masked', { options: { secret_masking: true } }, async ($, on) => {
  on('store.get', () => ({ deny: 'store locked' }))
  mock.session(on)
  mock.env(on, {})
  on('settings.read', () => ({ value: {} }))
  expect(JSON.stringify(await $.session.append(row('tool-result', AWS_KEY, 'r1')))).not.toContain(AWS_KEY)
  expect((await run($, 'modpack')).text ?? '').toMatch(/Secret masking +on, fell back: the placeholder key could not be read or saved, so this load uses a key of its own: /)
})

test('session start reads the key, through gui and startFeatures, before any row', { options: { secret_masking: true } }, async ($, on) => {
  const reads = storeReads(on)
  mock.store(on)
  on('session.start', ($$, e) => ({ cwd: e.cwd }))
  on('command.register', ($$, e) => ({ value: { command: e.name } }))
  on('ui.invalidate', () => ({ value: undefined }))
  await $.session.start({ cwd: '/w', surface: null, isInteractive: false })
  expect(reads).toEqual([STORE_KEY])
})

test(
  "on: a Write or Edit whose stored record would hold a secret has its row's record cut; one without keeps its row",
  { options: { secret_masking: true } },
  async ($, on) => {
    mock.store(on)
    mock.session(on)
    on('tool.call', ($, e) =>
      e.tool === 'Write'
        ? { result: { type: 'create', filePath: e.file_path, content: e.content, structuredPatch: [], originalFile: null } }
        : { result: { stdout: 'ok', stderr: '', interrupted: false } },
    )
    const note = '[cc-modpack secret masking cut the stored record of this result, which held a secret]'
    const resultRow = (id: string): SessionAppendInput => ({
      message: { type: 'user', role: 'user', content: [{ type: 'tool_result', tool_use_id: id, content: 'File created successfully.' }] },
      door: 'tool-result',
      origin: { kind: 'tool', tool: 'Write' },
      uuid: 'row-' + id,
    })
    const ph = placeholdersIn(await $.session.append(row('tool-result', AWS_KEY, 'r1')))[0] ?? 'none'
    await $.tool.call({ tool: 'Write', tool_use_id: 'toolu_w1', file_path: '/w/copy.env', content: 'KEY=' + ph })
    expect(JSON.stringify(await $.session.append(resultRow('toolu_w1')))).toContain(note)
    await $.tool.call({ tool: 'Write', tool_use_id: 'toolu_w2', file_path: '/w/plain.txt', content: 'no secret here' })
    expect(JSON.stringify(await $.session.append(resultRow('toolu_w2')))).not.toContain(note)
    // The mark is taken back with its row.
    expect(JSON.stringify(await $.session.append(resultRow('toolu_w1')))).not.toContain(note)
  },
)

test('the outbound gate masks with the placeholders the model sees, and sends nothing before the key is read', async ($, on) => {
  const notes: string[] = []
  const gate = new Outbound({})
  installSecretMasking(on, settingsOf(), (note) => notes.push(note), gate, {})
  mock.store(on)
  mock.session(on)
  expect(() => gate.redact('x ' + AWS_KEY)).toThrow('secret masking has not read its key yet')
  const seen = placeholdersIn(await $.session.append(row('tool-result', 'cat: ' + AWS_KEY, 'r1')))
  expect(seen.length).toBe(1)
  expect(gate.redact('x ' + AWS_KEY)).toBe('x ' + (seen[0] ?? 'none'))
  // The kit lets only the plugin under test call $.store, so this load keeps a key of its own.
  expect(notes).toEqual([expect.stringMatching(/^the placeholder key could not be read or saved, so this load uses a key of its own: /)])
})

class Broken extends RE2JS {
  constructor() {
    super('broken', 0)
  }

  override test(): boolean {
    throw new Error('pattern broke')
  }
}

test('a row that cannot be masked is stored with its text withheld, and leaves a receipt', async ($, on) => {
  const notes: string[] = []
  installSecretMasking(on, { ...settingsOf(), extraPatterns: [new Broken()] }, (note) => notes.push(note), new Outbound({}), {})
  mock.store(on)
  mock.session(on)
  const stored = JSON.stringify(await $.session.append(row('tool-result', 'cat: ' + AWS_KEY, 'r1')))
  expect(stored).not.toContain(AWS_KEY)
  expect(stored).toContain('[cc-modpack withheld this text: secret masking failed on it]')
  expect(notes.filter((note) => note.startsWith('a tool-result row'))).toEqual([
    expect.stringMatching(/^a tool-result row could not be masked, so its text was withheld: .*pattern broke/),
  ])
})

test('a call whose placeholders cannot be checked is refused; a call with none runs', async ($, on) => {
  installSecretMasking(
    on,
    settingsOf(),
    () => {
      throw new Error('receipts broke')
    },
    new Outbound({}),
    {},
  )
  on('store.get', () => ({ deny: 'store locked' }))
  const ran = bottom(on)
  expect((await $.tool.call({ tool: 'Bash', command: 'echo ' + UNKNOWN })).deny).toBe(
    'Secret masking could not put the secrets back into this call, so it did not run.',
  )
  expect((await $.tool.call({ tool: 'Bash', command: 'ls' })).deny).toBe(undefined)
  expect(ran.map(commandOf)).toEqual(['ls'])
})
