import type { ApiContentBlock, On, SessionAppendInput, StateValue, ToolCallInput } from 'claude-code'
import { expect, mock, test, type Engine } from 'claude-code/testing'
import { RE2JS } from '../hooks/vendor/re2js/index.js'
import { parse } from '../hooks/core/config'
import { ownKeys, type Enabled } from '../hooks/core/install'
import { EnvKeys, KEY_VARIABLES } from '../hooks/core/key-variable'
import { Outbound } from '../hooks/core/outbound'
import { installSecretMasking } from '../hooks/features/secret-masking'
import {
  Masker,
  RESULT_TOOLS,
  SETTABLE_NAMES,
  cutRecords,
  detectors,
  hmacSha256,
  keyFromStore,
  keptNames,
  keyRecord,
  maskBlocks,
  maskRecord,
  masksDoor,
  namesFromKept,
  namesIn,
  recordHoldsSecret,
  references,
  restoreCall,
  sha256,
  tagOf,
  withExports,
  withheldBlocks,
  type Binding,
  type FileCall,
} from '../hooks/features/secret-masking.lib'

// Every fixture is joined from parts, so a secret scan of this folder flags nothing.
const BODY = 'Ab3dEf6hIj9kLm2nOp5qRs8tUv1wXy4z'
const AWS_KEY = 'AKIA' + 'Q7ZK3M9TXW2PLR4V'
const AWS_KEY_2 = 'AKIA' + 'B4YH8N2RWQ7MKD3C'
const OPENAI_KEY = 'sk-' + 'proj-' + 'Zy9xW8vU7tS6rQ5pO4nM3lK2jI1h'
const TOKEN = 'tok9' + BODY
const OWN_KEY = 'ts1.' + BODY + '#!~'
const KEY = Uint8Array.from({ length: 32 }, (_, index) => index)
const OTHER_KEY = Uint8Array.from({ length: 32 }, (_, index) => 255 - index)
const STORE_KEY = 'secret-masking-key'
const AWS_NAME = 'CCMP_AWS_ACCESS_KEY_1'
const ID = 'toolu_01'

const hex = (bytes: Uint8Array): string => Array.from(bytes, (byte) => byte.toString(16).padStart(2, '0')).join('')
const utf8 = (text: string): Uint8Array => new TextEncoder().encode(text)

function settingsOf(options: Readonly<Record<string, unknown>> = {}): Enabled<'secret_masking'> {
  const { config, issues } = parse({ secret_masking: true, ...options })
  if (issues.length > 0 || !config.secret_masking.enabled) throw new Error('bad test options: ' + JSON.stringify(issues))
  return config.secret_masking
}

function maskerOf(options: Readonly<Record<string, unknown>> = {}, key: Uint8Array = KEY): Masker {
  const settings = settingsOf(options)
  return new Masker(key, detectors(ownKeys(options), settings.extraPatterns), settings)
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

test('a secret becomes $CCMP_<LABEL>_<n>, or $CCMP_<n> with labels off: a shell name with no brace, backtick or quote', () => {
  const masker = maskerOf()
  const masked = masker.mask('id=' + AWS_KEY + ' id2=' + AWS_KEY_2 + ' again=' + AWS_KEY + '\n')
  expect(masked).toBe('id=$CCMP_AWS_ACCESS_KEY_1 id2=$CCMP_AWS_ACCESS_KEY_2 again=$CCMP_AWS_ACCESS_KEY_1\n')
  // Detectors run in order, so the API key, found first, takes the first number.
  expect(maskerOf({ secret_masking_show_labels: false }).mask('id=' + AWS_KEY + ' ' + OPENAI_KEY)).toBe('id=$CCMP_2 $CCMP_1')
  for (const name of [...masker.bindings().map((binding) => binding.name), ...SETTABLE_NAMES]) {
    expect(name).toMatch(/^CCMP_[A-Z0-9_]+$/)
  }
  expect(masker.bindings().map(({ tag }) => tag)).toEqual([tagOf(KEY, AWS_KEY), tagOf(KEY, AWS_KEY_2)])
})

test('a name followed by a letter, digit or underscore is written ${NAME}, so a shell ends it there', () => {
  const masker = maskerOf()
  expect(masker.mask(AWS_KEY + 'x ' + AWS_KEY + '_1 ' + AWS_KEY + '9 ' + AWS_KEY + '-x ' + AWS_KEY)).toBe(
    '${CCMP_AWS_ACCESS_KEY_1}x ${CCMP_AWS_ACCESS_KEY_1}_1 ${CCMP_AWS_ACCESS_KEY_1}9 $CCMP_AWS_ACCESS_KEY_1-x $CCMP_AWS_ACCESS_KEY_1',
  )
  expect(masker.restore('${CCMP_AWS_ACCESS_KEY_1}x').text).toBe(AWS_KEY + 'x')
})

test("the pack's own keys, the gate's formats and extra patterns are masked; short matches, names and tokens are not", () => {
  const masker = maskerOf({
    typesafe_key: ' ' + OWN_KEY + '\n',
    deepseek_key: BODY,
    secret_masking_extra_patterns: 'pw-[a-z]{4,} [A-Z0-9]{12}',
  })
  const redacted = '⟦SECRET:API_KEY:REDACTED⟧'
  const text = [OWN_KEY, BODY, AWS_KEY, OPENAI_KEY, 'pw-abcdefgh', 'pw-abcd', 'ZZZZZZZZ1234', redacted, '$CCMP_PATTERN_9', '${CCMP_PATTERN_8}'].join(' | ')
  expect(masker.mask(text)).toBe(
    [
      '$CCMP_TYPESAFE_KEY_1',
      '$CCMP_DEEPSEEK_KEY_1',
      '$CCMP_AWS_ACCESS_KEY_1',
      '$CCMP_API_KEY_1',
      '$CCMP_PATTERN_1',
      'pw-abcd',
      '$CCMP_PATTERN_2',
      redacted,
      '$CCMP_PATTERN_9',
      '${CCMP_PATTERN_8}',
    ].join(' | '),
  )
})

test('a value once masked is masked wherever it shows, even without the context its format needs', () => {
  const masker = maskerOf()
  expect(masker.mask('Authorization: Bearer ' + TOKEN)).toBe('Authorization: Bearer $CCMP_BEARER_TOKEN_1')
  // What echo "$CCMP_BEARER_TOKEN_1" prints: the bare token.
  expect(masker.mask(TOKEN + '\n')).toBe('$CCMP_BEARER_TOKEN_1\n')
  expect(maskerOf().mask(TOKEN)).toBe(TOKEN)
})

test('masking is deterministic and idempotent, a repeated value keeps its name, and only the tags depend on the key', () => {
  const text = 'a ' + AWS_KEY + ' b ' + OPENAI_KEY + ' c ' + AWS_KEY
  const masker = maskerOf()
  const once = masker.mask(text)
  expect(once).toBe('a $CCMP_AWS_ACCESS_KEY_1 b $CCMP_API_KEY_1 c $CCMP_AWS_ACCESS_KEY_1')
  expect(maskerOf().mask(text)).toBe(once)
  expect(masker.mask(once)).toBe(once)
  expect(maskerOf().mask(once)).toBe(once)
  const other = maskerOf({}, OTHER_KEY)
  expect(other.mask(text)).toBe(once)
  expect(other.bindings().map(({ tag }) => tag)).not.toEqual(masker.bindings().map(({ tag }) => tag))
})

test('a name the conversation shows is never minted again, and a bound name takes back the value its tag names', () => {
  const settings = settingsOf()
  const found = detectors([], settings.extraPatterns)
  const reserved = new Masker(KEY, found, settings, [], [AWS_NAME])
  expect(reserved.mask(AWS_KEY_2)).toBe('$CCMP_AWS_ACCESS_KEY_2')
  expect(reserved.valueOf(AWS_NAME)).toBe(null)
  const bound = new Masker(KEY, found, settings, [{ name: 'CCMP_AWS_ACCESS_KEY_3', tag: tagOf(KEY, AWS_KEY), label: 'AWS_ACCESS_KEY' }])
  expect(bound.valueOf('CCMP_AWS_ACCESS_KEY_3')).toBe(null)
  expect(bound.mask(AWS_KEY_2 + ' ' + AWS_KEY)).toBe('$CCMP_AWS_ACCESS_KEY_1 $CCMP_AWS_ACCESS_KEY_3')
  expect(bound.takeUnsaved()).toEqual([
    ['CCMP_AWS_ACCESS_KEY_1', AWS_KEY_2],
    ['CCMP_AWS_ACCESS_KEY_3', AWS_KEY],
  ])
  expect(bound.takeUnsaved()).toEqual([])
  // fill (after a reload) checks the value against the tag.
  const reloaded = new Masker(KEY, found, settings, bound.bindings())
  expect(reloaded.fill('CCMP_AWS_ACCESS_KEY_3', AWS_KEY_2)).toBe(false)
  expect(reloaded.fill('CCMP_AWS_ACCESS_KEY_3', AWS_KEY)).toBe(true)
  expect(reloaded.fill('CCMP_AWS_ACCESS_KEY_3', AWS_KEY)).toBe(false)
  expect(reloaded.valueOf('CCMP_AWS_ACCESS_KEY_3')).toBe(AWS_KEY)
  expect(reloaded.takeUnsaved()).toEqual([])
  expect(new Masker(OTHER_KEY, found, settings, bound.bindings()).fill('CCMP_AWS_ACCESS_KEY_3', AWS_KEY)).toBe(false)
})

test('a shell command reads the names in $NAME, ${NAME} and ${NAME…} forms, and tokens that stand for no value', () => {
  expect(references('echo $CCMP_1 "${CCMP_2}x" ${CCMP_3:-d} ${#CCMP_4} $CCMP_1 CCMP_5 $HOME ⟦SECRET:API_KEY:REDACTED⟧')).toEqual({
    names: ['CCMP_1', 'CCMP_2', 'CCMP_3', 'CCMP_4'],
    tokens: ['⟦SECRET:API_KEY:REDACTED⟧'],
  })
  expect(references('ls -la')).toEqual({ names: [], tokens: [] })
})

test('values go back into file content, never into a path; an unknown name or a token refuses', () => {
  const masker = maskerOf()
  const name = masker.mask(AWS_KEY)
  const restored = (call: FileCall): FileCall | string => {
    const result = restoreCall(call, masker)
    return result.kind === 'restored' ? result.call : result.reason
  }
  expect(restored({ tool: 'Edit', tool_use_id: ID, file_path: '/w/' + name, old_string: 'k=' + name, new_string: name + name })).toEqual({
    tool: 'Edit',
    tool_use_id: ID,
    file_path: '/w/' + name,
    old_string: 'k=' + AWS_KEY,
    new_string: AWS_KEY + AWS_KEY,
  })
  expect(restored({ tool: 'Write', tool_use_id: ID, file_path: '/w/' + name, content: 'export K="' + name + '"' })).toEqual({
    tool: 'Write',
    tool_use_id: ID,
    file_path: '/w/' + name,
    content: 'export K="' + AWS_KEY + '"',
  })
  expect(restored({ tool: 'NotebookEdit', tool_use_id: ID, notebook_path: '/w/' + name + '.ipynb', new_source: 'x = "' + name + '"' })).toEqual({
    tool: 'NotebookEdit',
    tool_use_id: ID,
    notebook_path: '/w/' + name + '.ipynb',
    new_source: 'x = "' + AWS_KEY + '"',
  })
  const redacted = '⟦SECRET:API_KEY:REDACTED⟧'
  expect(restored({ tool: 'Write', tool_use_id: ID, file_path: '/w/a', content: name + ' $CCMP_AWS_ACCESS_KEY_7 ' + redacted })).toBe(
    'Secret masking refused this call. $CCMP_AWS_ACCESS_KEY_7 holds no secret in this session, as after a restart. ' +
      'Read the secret from its source again to get a name that works. ' +
      redacted +
      ' stands for no value.',
  )
})

test('an export line carries a value the pack could not set as data, whatever it holds, and leaves the command as it was', () => {
  const value = "a'b $(rm -rf ~); `id` \"q\" \\ \n-----END"
  expect(withExports('echo "$CCMP_PATTERN_5" | wc -c', [['CCMP_PATTERN_5', value]])).toBe(
    "export CCMP_PATTERN_5='a'\\''b $(rm -rf ~); `id` \"q\" \\ \n-----END'\necho \"$CCMP_PATTERN_5\" | wc -c",
  )
})

test('every door is decided, and each masks', () => {
  const doors: readonly SessionAppendInput['door'][] = [
    'prompt', 'command', 'response', 'tool-result', 'tool-message', 'delivery', 'attachment', 'hook-context', 'note', 'compaction', 'notice', 'queue',
  ]
  expect(doors.filter(masksDoor)).toEqual(doors)
})

test('the kept names hold names, tags and labels, never a value, and parse by their version', () => {
  const masker = maskerOf()
  masker.mask(AWS_KEY)
  const record = keptNames(masker.bindings())
  expect(JSON.stringify(record)).not.toContain(AWS_KEY)
  expect(namesFromKept(JSON.parse(JSON.stringify(record)))).toEqual([{ name: AWS_NAME, tag: tagOf(KEY, AWS_KEY), label: 'AWS_ACCESS_KEY' }])
  expect(namesFromKept(undefined)).toEqual([])
  const bound = { name: AWS_NAME, tag: tagOf(KEY, AWS_KEY), label: 'AWS_ACCESS_KEY' }
  for (const bad of [null, '{}', { names: [bound] }, { version: 2, names: [bound] }, { version: 1, names: [{ ...bound, name: 'CCMP_HOME' }] }, { version: 1, names: [{ ...bound, tag: AWS_KEY }] }]) {
    expect(namesFromKept(bad)).toBe(null)
  }
})

test('the names a conversation shows are found in any text, and nothing else is', () => {
  expect(namesIn('{"text":"$CCMP_AWS_ACCESS_KEY_1 and ${CCMP_2}x, CCMP_NAMES, $CCMP_HOME, CCMP_3, $CCMP_1abc"}')).toEqual([
    'CCMP_AWS_ACCESS_KEY_1',
    'CCMP_2',
    'CCMP_3',
  ])
})

test('rows: text blocks and tool result text are masked, other blocks pass, and an unchanged row comes back as null', () => {
  const masker = maskerOf()
  const name = '$' + AWS_NAME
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
    { type: 'text', text: 'k ' + name, cache_control: { type: 'ephemeral' } },
    { type: 'tool_result', tool_use_id: 't1', content: name, is_error: false },
    { type: 'tool_result', tool_use_id: 't2', content: [{ type: 'text', text: name }, image] },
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

test('a record holds a secret when any text in it would be masked, held values included, and a cut row gets a note on each marked result', () => {
  const masker = maskerOf({ secret_masking_min_length: 21 })
  expect(masker.holdsSecret('id ' + AWS_KEY)).toBe(false)
  expect(maskerOf().holdsSecret('id $' + AWS_NAME + ' ⟦SECRET:API_KEY:REDACTED⟧')).toBe(false)
  const held = maskerOf()
  held.mask('Bearer ' + TOKEN)
  expect(held.holdsSecret('KEY=' + TOKEN)).toBe(true)
  expect(held.takeUnsaved().length).toBe(1)
  expect(held.holdsSecret('KEY=' + AWS_KEY)).toBe(true)
  expect(held.takeUnsaved()).toEqual([])
  const edit = { filePath: '/w/a.env', originalFile: 'MODE=dev\nKEY=' + AWS_KEY + '\n', structuredPatch: [{ lines: ['-MODE=dev', '+MODE=prod'] }] }
  expect(recordHoldsSecret(edit, held)).toBe(true)
  expect(recordHoldsSecret({ ...edit, originalFile: 'MODE=dev\n' }, held)).toBe(false)
  expect(recordHoldsSecret([1, null, { deep: [AWS_KEY] }], held)).toBe(true)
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
  'Bearer ', 'sk-', 'sk-ant-', 'ghp_', 'github_pat_', 'AKIA', 'pw-', '\\n', '\r\n', '$$', '$(', '${', '`', '$', '_',
  '-----BEGIN RSA PRIVATE ' + 'KEY-----', '-----END PRIVATE ' + 'KEY-----', '⟦', '⟧', '⟦SECRET:', 'SECRET:AWS_ACCESS_KEY:', '==\n',
]
// What may follow a secret: a name character makes the masker write ${NAME}.
const AFTER: readonly string[] = [' ', '\n', '"', "'", ';', ')', 'x', '_', '9', 'Z', '-', '$', '{', '']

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

/**
 * The oracle for a shell command: each $NAME or ${NAME} that names a CCMP_
 * variable becomes its value, a name running to the first character that is
 * not a letter, digit or underscore, as POSIX reads it. Any other $ stays as
 * written ($$ too, which bash would read as its PID).
 */
function shellExpand(command: string, valueOf: (name: string) => string | null): string | null {
  let out = ''
  for (let at = 0; at < command.length; ) {
    const char = command.charAt(at)
    if (char !== '$') {
      out += char
      at += 1
      continue
    }
    const braced = command.charAt(at + 1) === '{'
    let end = at + (braced ? 2 : 1)
    while (end < command.length && /[A-Za-z0-9_]/.test(command.charAt(end))) end += 1
    const name = command.slice(at + (braced ? 2 : 1), end)
    if (!name.startsWith('CCMP_') || (braced && command.charAt(end) !== '}')) {
      out += char
      at += 1
      continue
    }
    const value = valueOf(name)
    if (value === null) return null
    out += value
    at = braced ? end + 1 : end
  }
  return out
}

test(
  'property: mask then restore is the identity on file content and, through the shell, on commands; no planted secret survives; paths stay masked; an unknown name refuses',
  { timeoutMs: 60_000 },
  () => {
    const seed = 0x5ec7e75
    const rand = generator(seed)
    const failures: string[] = []
    let cases = 0
    for (let index = 0; index < 300 && failures.length < 10; index += 1) {
      const ownKey = ownKeyOf(rand)
      const options = { typesafe_key: ownKey, secret_masking_extra_patterns: 'pw-[a-z]{8,}', secret_masking_show_labels: rand() < 0.7 }
      const planted: Planted[] = []
      let text = ''
      for (let parts = 1 + Math.floor(rand() * 10); parts > 0; parts -= 1) {
        const roll = rand()
        if (roll < 0.4) {
          const item = pick(rand, plant(rand, ownKey))
          planted.push(item)
          text += pick(rand, [' ', '\n', '"', "'", '=', ':', '(', '\\n', '$']) + item.text + pick(rand, AFTER)
        } else if (roll < 0.7) text += pick(rand, TRICKY)
        else text += pick(rand, [...ALNUM, ...OTHER])
      }
      if (text.includes('CCMP_') || /⟦SECRET:(?:[A-Z0-9_]{1,32}:)?(?:[A-Z0-9]{12}|REDACTED)⟧/.test(text)) continue
      cases += 1
      const where = 'seed ' + seed + ' case ' + index + ': '
      const masker = maskerOf(options)
      const masked = masker.mask(text)
      if (maskerOf(options).mask(text) !== masked) failures.push(where + 'two maskers disagree')
      if (masker.mask(masked) !== masked) failures.push(where + 'masking a masked text changed it')
      for (const { secret } of planted) {
        for (let at = 0; at + 12 <= secret.length; at += 1) {
          if (!masked.includes(secret.slice(at, at + 12))) continue
          failures.push(where + 'part of a planted secret survived: ' + JSON.stringify(secret.slice(0, 6)) + '…')
          break
        }
      }
      for (const found of masked.matchAll(/\$\{(CCMP_[A-Za-z0-9_]*)\}(.?)/gu)) {
        if (!/^[A-Za-z0-9_]$/.test(found[2] ?? '')) failures.push(where + 'a brace where no name character follows: ' + found[0])
      }
      for (const { name } of masker.bindings()) if (!/^CCMP_[A-Z0-9_]+$/.test(name)) failures.push(where + 'not a shell name: ' + name)
      const { names, tokens } = references(masked)
      if (tokens.length > 0 || names.some((name) => masker.valueOf(name) === null)) failures.push(where + 'Bash would refuse the masked text')
      if (shellExpand(masked, (name) => masker.valueOf(name)) !== text) failures.push(where + 'the shell would not read the original back')
      const path = '/w/' + masked
      const calls: readonly (readonly [FileCall, FileCall])[] = [
        [
          { tool: 'Edit', tool_use_id: ID, file_path: path, old_string: masked, new_string: 'x' + masked },
          { tool: 'Edit', tool_use_id: ID, file_path: path, old_string: text, new_string: 'x' + text },
        ],
        [{ tool: 'Write', tool_use_id: ID, file_path: path, content: masked }, { tool: 'Write', tool_use_id: ID, file_path: path, content: text }],
        [{ tool: 'NotebookEdit', tool_use_id: ID, notebook_path: path, new_source: masked }, { tool: 'NotebookEdit', tool_use_id: ID, notebook_path: path, new_source: text }],
      ]
      for (const [call, expected] of calls) {
        const result = restoreCall(call, masker)
        if (result.kind !== 'restored') failures.push(where + call.tool + ' refused: ' + result.reason)
        else if (JSON.stringify(result.call) !== JSON.stringify(expected)) failures.push(where + call.tool + ' did not come back as the original')
      }
      const unknown = pick(rand, ['$CCMP_AWS_ACCESS_KEY_99', '${CCMP_99}', '$CCMP_PATTERN_77'])
      if (restoreCall({ tool: 'Write', tool_use_id: ID, file_path: '/w/a', content: masked + ' ' + unknown }, masker).kind !== 'refused') {
        failures.push(where + 'a file call with an unknown name was not refused')
      }
      if (!references(masked + ' ' + unknown).names.some((name) => masker.valueOf(name) === null)) failures.push(where + 'a command with an unknown name would run')
    }
    expect(failures).toEqual([])
    expect(cases).toBeGreaterThan(250)
  },
)

test("property: the masker masks what the outbound gate's formats find, and the gate finds nothing left in masked text", { timeoutMs: 60_000 }, () => {
  // Texts hold no name or token of their own: a cut-short key block runs over one in the gate, while the masker stops at it.
  const seed = 0x0b0e2026
  const rand = generator(seed)
  const gate = new Outbound({})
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
    if (text.includes('CCMP_') || /⟦SECRET:(?:[A-Z0-9_]{1,32}:)?(?:[A-Z0-9]{12}|REDACTED)⟧/.test(text)) continue
    const masker = maskerOf()
    const masked = masker.mask(text)
    const labels = new Map(masker.bindings().map(({ name, label }) => [name, label]))
    const asRedacted = masked.replace(/\$\{(CCMP_[A-Za-z0-9_]*)\}|\$(CCMP_[A-Za-z0-9_]*)/g, (_, braced: string | undefined, bare: string | undefined) =>
      '⟦SECRET:' + (labels.get(braced ?? bare ?? '') ?? 'NONE') + ':REDACTED⟧',
    )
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

/** The names the pack sets and reads beneath it. */
type EnvCalls = { readonly sets: string[]; readonly gets: string[] }

/** The process environment beneath the pack: each set is kept, each get answered from it, a set of a name in `held` refused. */
function environment(
  on: On,
  initial: Readonly<Record<string, string>> = {},
  held: readonly string[] = [],
  calls: EnvCalls = { sets: [], gets: [] },
): Map<string, string> {
  const vars = new Map(Object.entries(initial))
  on('env.get', ($, e) => {
    calls.gets.push(e.name)
    return { value: vars.get(e.name) }
  })
  on('env.set', ($, e) => {
    calls.sets.push(e.name)
    if (held.includes(e.name)) return { value: { deny: 'held by policy' } }
    if (e.value === undefined) vars.delete(e.name)
    else vars.set(e.name, e.value)
    return { value: {} }
  })
  return vars
}

/** The conversation beneath the pack: the texts its messages show, read when asked. */
function conversation(on: On, state: { shown: readonly string[] } = { shown: [] }): { shown: readonly string[] } {
  on('session.messages', () => ({ value: state.shown.map((text) => ({ role: 'user' as const, content: [{ type: 'text' as const, text }] })) }))
  return state
}

type KeptValue = StateValue<'cc-modpack', 'secret-names'>
/** What the conversation keeps of Secret masking's names, as the engine's $.state holds it beneath the pack, and each write with its `lasts`. */
type Kept = { value: KeptValue | undefined; readonly writes: { readonly value: KeptValue; readonly lasts: string | undefined }[] }

function kept(on: On, value?: KeptValue): Kept {
  const host: Kept = { value, writes: [] }
  on('state.get', { plugin: 'cc-modpack', key: 'secret-names' }, () => ({ value: { value: host.value, version: host.writes.length } }))
  on('state.set', { plugin: 'cc-modpack', key: 'secret-names' }, ($$, e) => {
    host.writes.push({ value: e.value, lasts: e.lasts })
    host.value = e.value
    return { value: { isSet: true, version: host.writes.length } }
  })
  return host
}

/** Everything a load of the pack with Secret masking on reads beneath it. */
function world(on: On, initial: Readonly<Record<string, string>> = {}, store: Readonly<Record<string, unknown>> = {}, calls?: EnvCalls): Map<string, string> {
  mock.store(on, store)
  mock.session(on)
  conversation(on)
  return environment(on, initial, [], calls)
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

const namesInRow = (value: unknown): readonly string[] => namesIn(JSON.stringify(value))
const commandOf = (call: ToolCallInput | undefined): string | undefined => (call?.tool === 'Bash' ? call.command : undefined)
const ON = { options: { secret_masking: true } }

test('off: no row is masked, and a name reaches the tool as it is, with nothing set', async ($, on) => {
  const vars = world(on)
  const ran = bottom(on)
  expect(JSON.stringify(await $.session.append(row('tool-result', 'cat: ' + AWS_KEY, 'r1')))).toContain(AWS_KEY)
  await $.tool.call({ tool: 'Bash', command: 'echo $' + AWS_NAME })
  expect(commandOf(ran[0])).toBe('echo $' + AWS_NAME)
  expect([...vars.keys()]).toEqual([])
})

test('on: rows by every door are masked, each name is set and kept before its row is stored, and Bash runs unchanged with the value set', ON, async ($, on) => {
  const host = kept(on)
  const vars = world(on)
  const ran = bottom(on)
  const setWhenStored: (string | undefined)[] = []
  const keptWhenStored: number[] = []
  on('session.append', { door: 'tool-result' }, ($$, e, next) => {
    setWhenStored.push(vars.get(AWS_NAME))
    keptWhenStored.push(host.writes.length)
    return next(e)
  })
  const stored = await $.session.append(row('tool-result', 'cat: ' + AWS_KEY, 'r1'))
  expect(JSON.stringify(stored)).not.toContain(AWS_KEY)
  expect(namesInRow(stored)).toEqual([AWS_NAME])
  expect(setWhenStored).toEqual([AWS_KEY])
  expect(keptWhenStored).toEqual([1])
  expect(host.writes).toEqual([{ value: { version: 1, names: [{ name: AWS_NAME, tag: expect.any(String), label: 'AWS_ACCESS_KEY' }] }, lasts: 'transcript' }])
  expect(JSON.stringify(host.writes)).not.toContain(AWS_KEY)
  for (const door of ['prompt', 'command', 'response', 'tool-message', 'delivery', 'attachment', 'hook-context', 'note', 'compaction', 'notice', 'queue'] as const) {
    expect(namesInRow(await $.session.append(row(door, 'key ' + AWS_KEY, door)))).toEqual([AWS_NAME])
  }
  const command = 'echo "$' + AWS_NAME + '" | wc -c'
  expect((await $.tool.call({ tool: 'Bash', tool_use_id: 'toolu_b1', command, description: 'count' })).deny).toBe(undefined)
  expect(ran).toEqual([{ tool: 'Bash', tool_use_id: 'toolu_b1', command, description: 'count' }])
  expect(vars.get(AWS_NAME)).toBe(AWS_KEY)
})

test(
  'on: an unknown name, a name the conversation showed before this load, and a token refuse; a path keeps its name; a command with none runs as it came',
  ON,
  async ($, on) => {
    const reads = storeReads(on)
    mock.store(on)
    mock.session(on)
    conversation(on, { shown: ['earlier: $CCMP_AWS_ACCESS_KEY_1'] })
    environment(on)
    const ran = bottom(on)
    await $.tool.call({ tool: 'Bash', command: 'ls -la' })
    expect(commandOf(ran[0])).toBe('ls -la')
    // The key is read once, to mask what ls printed.
    expect(reads).toEqual([STORE_KEY])
    expect(namesInRow(await $.session.append(row('tool-result', AWS_KEY, 'r1')))).toEqual(['CCMP_AWS_ACCESS_KEY_2'])
    expect(reads).toEqual([STORE_KEY])
    expect((await $.tool.call({ tool: 'Bash', command: 'echo $CCMP_AWS_ACCESS_KEY_2 $' + AWS_NAME + ' ${CCMP_9}x' })).deny).toBe(
      'Secret masking refused this call. $CCMP_AWS_ACCESS_KEY_1, $CCMP_9 hold no secret in this session, as after a restart. ' +
        'Read the secret from its source again to get a name that works.',
    )
    // A name run on past a bound one gets the form that ends it.
    expect((await $.tool.call({ tool: 'Bash', command: 'echo $CCMP_AWS_ACCESS_KEY_2x' })).deny).toBe(
      'Secret masking refused this call. $CCMP_AWS_ACCESS_KEY_2x holds no secret in this session, as after a restart. ' +
        'Read the secret from its source again to get a name that works. $CCMP_AWS_ACCESS_KEY_2x reads as one longer name: write ${CCMP_AWS_ACCESS_KEY_2}x.',
    )
    const redacted = '⟦SECRET:API_KEY:REDACTED⟧'
    expect((await $.tool.call({ tool: 'Write', file_path: '/w/a', content: redacted })).deny).toBe(
      'Secret masking refused this call. ' + redacted + ' stands for no value.',
    )
    const name = '$CCMP_AWS_ACCESS_KEY_2'
    expect((await $.tool.call({ tool: 'Edit', file_path: '/w/' + name, old_string: name, new_string: 'x' + name })).deny).toBe(undefined)
    expect(ran.length).toBe(2)
    const edit = ran[1]
    expect(edit?.tool === 'Edit' && [edit.file_path, edit.old_string, edit.new_string]).toEqual(['/w/' + name, AWS_KEY, 'x' + AWS_KEY])
  },
)

test('on: a name that cannot be set goes into the command as an export line, with a receipt in /modpack', ON, async ($, on) => {
  mock.store(on)
  mock.session(on)
  conversation(on)
  environment(on, {}, [AWS_NAME])
  on('settings.read', () => ({ value: {} }))
  const ran = bottom(on)
  await $.session.append(row('tool-result', AWS_KEY, 'r1'))
  expect((await $.tool.call({ tool: 'Bash', command: 'echo "$' + AWS_NAME + '"' })).deny).toBe(undefined)
  expect(commandOf(ran[0])).toBe('export ' + AWS_NAME + "='" + AWS_KEY + "'\necho \"$" + AWS_NAME + '"')
  expect((await run($, 'modpack')).text ?? '').toMatch(
    /Secret masking +on, fell back: \$CCMP_AWS_ACCESS_KEY_1 could not be set \(held by policy\), so commands that use it carry its value/,
  )
})

test('on: after a reload a kept name takes back its value from the environment when its tag checks out', ON, async ($, on) => {
  kept(on, keptNames([{ name: AWS_NAME, tag: tagOf(KEY, AWS_KEY), label: 'AWS_ACCESS_KEY' }]))
  mock.store(on, { [STORE_KEY]: keyRecord(KEY) })
  mock.session(on)
  conversation(on, { shown: ['$' + AWS_NAME] })
  const vars = environment(on, { [AWS_NAME]: AWS_KEY })
  const ran = bottom(on)
  expect((await $.tool.call({ tool: 'Bash', command: 'echo $' + AWS_NAME })).deny).toBe(undefined)
  expect(commandOf(ran[0])).toBe('echo $' + AWS_NAME)
  expect(namesInRow(await $.session.append(row('tool-result', AWS_KEY + ' ' + AWS_KEY_2, 'r1')))).toEqual([AWS_NAME, 'CCMP_AWS_ACCESS_KEY_2'])
  expect(vars.get('CCMP_AWS_ACCESS_KEY_2')).toBe(AWS_KEY_2)
})

test('on: a value whose tag does not check out gives no value back, and the value its tag names takes the name back', ON, async ($, on) => {
  kept(on, keptNames([{ name: AWS_NAME, tag: tagOf(KEY, AWS_KEY), label: 'AWS_ACCESS_KEY' }]))
  mock.store(on, { [STORE_KEY]: keyRecord(KEY) })
  mock.session(on)
  conversation(on)
  const vars = environment(on, { [AWS_NAME]: AWS_KEY_2 })
  bottom(on)
  expect((await $.tool.call({ tool: 'Bash', command: 'echo $' + AWS_NAME })).deny).toMatch(/^Secret masking refused this call\. \$CCMP_AWS_ACCESS_KEY_1 holds no secret/)
  expect(namesInRow(await $.session.append(row('tool-result', AWS_KEY_2 + ' ' + AWS_KEY, 'r1')))).toEqual(['CCMP_AWS_ACCESS_KEY_2', AWS_NAME])
  expect(vars.get(AWS_NAME)).toBe(AWS_KEY)
})

test('on: a variable whose name the conversation keeps no binding for gives no value back, as in a child process that inherits it', ON, async ($, on) => {
  kept(on)
  mock.store(on, { [STORE_KEY]: keyRecord(KEY) })
  mock.session(on)
  conversation(on, { shown: ['$' + AWS_NAME] })
  environment(on, { [AWS_NAME]: AWS_KEY })
  bottom(on)
  expect((await $.tool.call({ tool: 'Bash', command: 'echo $' + AWS_NAME })).deny).toMatch(/^Secret masking refused this call\. \$CCMP_AWS_ACCESS_KEY_1 holds no secret/)
  expect(namesInRow(await $.session.append(row('tool-result', AWS_KEY, 'r1')))).toEqual(['CCMP_AWS_ACCESS_KEY_2'])
})

test('on: after a resume in a new process, a secret read again gets back its kept name, and what is kept then is what was kept before', ON, async ($, on) => {
  // A new process: the kept names come back with the conversation, the environment holds none of the values.
  const before = keptNames([{ name: AWS_NAME, tag: tagOf(KEY, AWS_KEY), label: 'AWS_ACCESS_KEY' }])
  const host = kept(on, before)
  mock.store(on, { [STORE_KEY]: keyRecord(KEY) })
  mock.session(on)
  conversation(on, { shown: ['cat: $' + AWS_NAME] })
  const vars = environment(on)
  const ran = bottom(on)
  expect((await $.tool.call({ tool: 'Bash', command: 'echo $' + AWS_NAME })).deny).toMatch(/^Secret masking refused this call. \$CCMP_AWS_ACCESS_KEY_1 holds no secret/)
  expect(namesInRow(await $.session.append(row('tool-result', 'cat: ' + AWS_KEY, 'r1')))).toEqual([AWS_NAME])
  expect(vars.get(AWS_NAME)).toBe(AWS_KEY)
  expect((await $.tool.call({ tool: 'Bash', command: 'echo $' + AWS_NAME })).deny).toBe(undefined)
  expect(commandOf(ran[0])).toBe('echo $' + AWS_NAME)
  // The next resume starts from the same kept names, so it gives the same name again.
  expect(host.writes).toEqual([{ value: before, lasts: 'transcript' }])
})

test('on: kept names of a form this version cannot read leave a receipt, and the names the conversation shows are not minted again', ON, async ($, on) => {
  kept(on, { version: 1, names: [{ name: 'CCMP_HOME', tag: tagOf(KEY, AWS_KEY), label: 'AWS_ACCESS_KEY' }] })
  mock.store(on, { [STORE_KEY]: keyRecord(KEY) })
  mock.session(on)
  conversation(on, { shown: ['$' + AWS_NAME] })
  environment(on, { [AWS_NAME]: AWS_KEY })
  on('settings.read', () => ({ value: {} }))
  expect(namesInRow(await $.session.append(row('tool-result', AWS_KEY, 'r1')))).toEqual(['CCMP_AWS_ACCESS_KEY_2'])
  expect((await run($, 'modpack')).text ?? '').toMatch(
    /Secret masking +on, fell back: the secret names kept with the conversation have a form this version cannot read, so names from before this load hold no secret/,
  )
})

test('on: a kept-names write the engine refuses leaves a receipt, and the row is still stored masked', ON, async ($, on) => {
  on('state.set', { plugin: 'cc-modpack', key: 'secret-names' }, () => ({ deny: 'over the cap' }))
  world(on)
  on('settings.read', () => ({ value: {} }))
  const stored = await $.session.append(row('tool-result', AWS_KEY, 'r1'))
  expect(namesInRow(stored)).toEqual([AWS_NAME])
  expect(JSON.stringify(stored)).not.toContain(AWS_KEY)
  expect((await run($, 'modpack')).text ?? '').toMatch(/fell back: the secret names could not be kept with the conversation \(.*over the cap.*\), so after a resume/)
})

test('on: a conversation swap the engine refuses keeps the masker', ON, async ($, on) => {
  world(on)
  on('session.load', () => ({ skip: 'refused for the test' }))
  const ran = bottom(on)
  await $.session.append(row('tool-result', AWS_KEY, 'r1'))
  expect(await $.session.load({ id: 'session-2' })).toEqual({ skip: 'refused for the test' })
  expect((await $.tool.call({ tool: 'Bash', command: 'echo $' + AWS_NAME })).deny).toBe(undefined)
  expect(commandOf(ran[0])).toBe('echo $' + AWS_NAME)
})

test('on: the prompt gains one section, last, the same bytes each time; off it gains none', ON, async ($, on) => {
  world(on)
  on('prompt.compose', () => ({ sections: [{ id: 'intro', text: 'You are Claude.', scope: 'shared' as const }] }))
  const compose = () => $.prompt.compose({ model: 'claude-sonnet', promptModel: 'claude-sonnet', surfaces: [], tools: [], outputStyle: null, traits: [] })
  const first = await compose()
  const again = await compose()
  expect(first.sections.map(({ id, scope }) => [id, scope])).toEqual([
    ['intro', 'shared'],
    ['cc-modpack:secret-masking', 'session'],
  ])
  expect(JSON.stringify(again)).toBe(JSON.stringify(first))
  expect(first.sections.at(-1)?.text).toMatch(/^Secret masking is on\. .*never in single quotes\./s)
  // A typed fake key in a test is masked like a real one, so the model is told to generate one.
  expect(first.sections.at(-1)?.text).toContain('Have the test generate a random one when it runs')
})

test('off: the prompt gains no section', async ($, on) => {
  on('prompt.compose', () => ({ sections: [{ id: 'intro', text: 'You are Claude.', scope: 'shared' as const }] }))
  const composed = await $.prompt.compose({ model: 'claude-sonnet', promptModel: 'claude-sonnet', surfaces: [], tools: [], outputStyle: null, traits: [] })
  expect(composed.sections.map(({ id }) => id)).toEqual(['intro'])
})

test('on: a key in $.store gives the tags', ON, async ($, on) => {
  const host = kept(on)
  world(on, {}, { [STORE_KEY]: keyRecord(KEY) })
  await $.session.append(row('tool-result', AWS_KEY, 'r1'))
  expect(host.value).toEqual(keptNames([{ name: AWS_NAME, tag: tagOf(KEY, AWS_KEY), label: 'AWS_ACCESS_KEY' }]))
})

test('on: with no key in $.store one is made, saved and used', ON, async ($, on) => {
  const writes = storeWrites(on)
  const host = kept(on)
  world(on)
  await $.session.append(row('tool-result', AWS_KEY, 'r1'))
  expect(writes.length).toBe(1)
  const saved = keyFromStore(writes[0])
  expect(saved === null ? 'no key saved' : host.value?.names.map(({ tag }) => tag)).toEqual([tagOf(saved ?? KEY, AWS_KEY)])
})

test('on: a stored key of another form is left alone, and a key of its own still masks, with a receipt in /modpack', ON, async ($, on) => {
  const future = { version: 2, key: 'a later form' }
  const writes = storeWrites(on)
  world(on, {}, { [STORE_KEY]: future })
  on('settings.read', () => ({ value: {} }))
  const stored = await $.session.append(row('tool-result', AWS_KEY, 'r1'))
  expect(JSON.stringify(stored)).not.toContain(AWS_KEY)
  expect(writes).toEqual([])
  expect((await run($, 'modpack')).text ?? '').toMatch(
    /Secret masking +on, fell back: the stored placeholder key has a form this version cannot read, so this load uses a key of its own\n/,
  )
})

test('on: a store that fails leaves a key of its own and a receipt, and rows are still masked', ON, async ($, on) => {
  on('store.get', () => ({ deny: 'store locked' }))
  mock.session(on)
  conversation(on)
  environment(on)
  on('settings.read', () => ({ value: {} }))
  expect(JSON.stringify(await $.session.append(row('tool-result', AWS_KEY, 'r1')))).not.toContain(AWS_KEY)
  expect((await run($, 'modpack')).text ?? '').toMatch(/Secret masking +on, fell back: the placeholder key could not be read or saved, so this load uses a key of its own: /)
})

test('session start opens the masker, through gui and startFeatures, before any row, and leaves the values an earlier load set', ON, async ($, on) => {
  const reads = storeReads(on)
  const vars = world(on, { [AWS_NAME]: AWS_KEY })
  on('session.start', ($$, e) => ({ cwd: e.cwd }))
  on('command.register', ($$, e) => ({ value: { command: e.name } }))
  on('ui.invalidate', () => ({ value: undefined }))
  await $.session.start({ cwd: '/w', surface: null, isInteractive: false })
  expect(reads).toEqual([STORE_KEY])
  expect(vars.get(AWS_NAME)).toBe(AWS_KEY)
})

test("on: a Write or Edit whose stored record would hold a secret has its row's record cut; one without keeps its row", ON, async ($, on) => {
  world(on)
  on('tool.call', ($$, e) =>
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
  await $.session.append(row('tool-result', 'Bearer ' + TOKEN, 'r1'))
  // A bare token: no format finds it, but the masker holds it.
  await $.tool.call({ tool: 'Write', tool_use_id: 'toolu_w1', file_path: '/w/copy.env', content: 'TOKEN=$CCMP_BEARER_TOKEN_1' })
  expect(JSON.stringify(await $.session.append(resultRow('toolu_w1')))).toContain(note)
  await $.tool.call({ tool: 'Write', tool_use_id: 'toolu_w2', file_path: '/w/plain.txt', content: 'no secret here' })
  expect(JSON.stringify(await $.session.append(resultRow('toolu_w2')))).not.toContain(note)
  // The mark is taken back with its row.
  expect(JSON.stringify(await $.session.append(resultRow('toolu_w1')))).not.toContain(note)
})

test('the outbound gate masks with the names the model sees, and sends nothing before the masker opens', async ($, on) => {
  const notes: string[] = []
  const gate = new Outbound({})
  installSecretMasking(on, settingsOf(), (note) => notes.push(note), { outbound: gate, ownKeys: [], env: new EnvKeys([], null) })
  // The test's own session.append hook would be a second without a matcher, so the kit stores rows alone.
  mock.store(on)
  conversation(on)
  environment(on)
  expect(() => gate.redact('x ' + AWS_KEY)).toThrow('secret masking has not read its key yet')
  const seen = namesInRow(await $.session.append(row('tool-result', 'cat: ' + AWS_KEY, 'r1')))
  expect(seen).toEqual([AWS_NAME])
  expect(gate.redact('x ' + AWS_KEY)).toBe('x $' + AWS_NAME)
  // The kit lets only the plugin under test call $.store, $.env and $.session, so this load keeps a key of its own, with receipts.
  expect(notes).toEqual(expect.arrayContaining([expect.stringMatching(/^the placeholder key could not be read or saved, so this load uses a key of its own: /)]))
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
  installSecretMasking(on, { ...settingsOf(), extraPatterns: [new Broken()] }, (note) => notes.push(note), { outbound: new Outbound({}), ownKeys: [], env: new EnvKeys([], null) })
  mock.store(on)
  conversation(on)
  environment(on)
  const stored = JSON.stringify(await $.session.append(row('tool-result', 'cat: ' + AWS_KEY, 'r1')))
  expect(stored).not.toContain(AWS_KEY)
  expect(stored).toContain('[cc-modpack withheld this text: secret masking failed on it]')
  expect(notes.filter((note) => note.startsWith('a tool-result row'))).toEqual([
    expect.stringMatching(/^a tool-result row could not be masked, so its text was withheld: .*pattern broke/),
  ])
})

test('a call whose names cannot be checked is refused, and so is one whose result cannot be masked, each with a receipt', async ($, on) => {
  const notes: string[] = []
  installSecretMasking(
    on,
    settingsOf(),
    (note) => {
      // The key's receipt throws, so the masker never opens.
      if (note.startsWith('the placeholder key')) throw new Error('receipts broke')
      notes.push(note)
    },
    { outbound: new Outbound({}), ownKeys: [], env: new EnvKeys([], null) },
  )
  on('store.get', () => ({ deny: 'store locked' }))
  const ran = bottom(on)
  const refusal = 'Secret masking could not check this call or what it returned, so it refused it.'
  expect((await $.tool.call({ tool: 'Bash', command: 'echo $CCMP_1' })).deny).toBe(refusal)
  // ls runs, but what it printed cannot be masked, so it is refused too.
  expect((await $.tool.call({ tool: 'Bash', command: 'ls' })).deny).toBe(refusal)
  expect(ran.map(commandOf)).toEqual(['ls'])
  expect(notes.filter((note) => note.startsWith('a Bash call'))).toEqual([
    'a Bash call could not be checked for secrets, so it was refused: receipts broke',
    'a Bash call could not be checked for secrets, so it was refused: receipts broke',
  ])
})

test('a result record has every text masked but its bytes, and comes back as the same object when it holds no secret', () => {
  const masker = maskerOf()
  const mask = (text: string): string => masker.mask(text)
  // Bytes that read as a key: masked, they would be broken.
  const bytes = 'AKIA' + 'QWERTYUIOPASDF12'
  const name = '$' + AWS_NAME
  const grep = { mode: 'content', filenames: ['a', 'k-' + AWS_KEY], content: 'a:1:' + AWS_KEY, numFiles: 2, parts: [{ text: AWS_KEY, base64: bytes }], data: bytes, image_data: bytes }
  expect(maskRecord(grep, mask)).toEqual({ ...grep, filenames: ['a', 'k-' + name], content: 'a:1:' + name, parts: [{ text: name, base64: bytes }] })
  const image = { stdout: bytes, stderr: AWS_KEY, isImage: true, interrupted: false }
  expect(maskRecord(image, mask)).toEqual({ ...image, stderr: name })
  expect(maskRecord({ stdout: bytes, isImage: false }, mask)).toEqual({ stdout: '$CCMP_AWS_ACCESS_KEY_2', isImage: false })
  const plain = { stdout: 'ok', parts: [1, null, { a: 'b' }] }
  expect(maskRecord(plain, mask)).toBe(plain)
  expect(['Read', 'Grep', 'Glob', 'LSP', 'Bash', 'ReadX', 'WebFetch', 'mcp__x__Read'].filter((tool) => RESULT_TOOLS.test(tool))).toEqual(['Read', 'Grep', 'Glob', 'LSP'])
})

test(
  'on: a Bash result is masked as the tool returns it, each new name set and kept first, so a script reads a secret and uses its name in one go, after a resume too',
  ON,
  async ($, on) => {
    // A new process after a resume: the kept name comes back with the conversation, and the environment holds no value.
    const before = keptNames([{ name: AWS_NAME, tag: tagOf(KEY, AWS_KEY), label: 'AWS_ACCESS_KEY' }])
    const host = kept(on, before)
    mock.store(on, { [STORE_KEY]: keyRecord(KEY) })
    mock.session(on)
    conversation(on, { shown: ['cat: $' + AWS_NAME] })
    const vars = environment(on)
    const ran: string[] = []
    on('tool.call', ($$, e) => {
      if (e.tool === 'Bash') ran.push(e.command)
      return { result: { stdout: e.tool === 'Bash' && e.command === 'cat creds' ? 'KEY=' + AWS_KEY + '\n' : '21\n', stderr: '', interrupted: false } }
    })
    const read = await $.tool.call({ tool: 'Bash', tool_use_id: 'repl_1', command: 'cat creds' })
    expect(read.result).toEqual({ stdout: 'KEY=$' + AWS_NAME + '\n', stderr: '', interrupted: false })
    expect(vars.get(AWS_NAME)).toBe(AWS_KEY)
    // No row is stored between the read and the use.
    const use = 'echo "$' + AWS_NAME + '" | wc -c'
    expect((await $.tool.call({ tool: 'Bash', tool_use_id: 'repl_2', command: use })).deny).toBe(undefined)
    expect(ran).toEqual(['cat creds', use])
    // The row stored after the script holds the name it got; masking it again changes nothing and keeps nothing new.
    expect(namesInRow(await $.session.append(row('tool-result', 'KEY=$' + AWS_NAME + '\n', 'r1')))).toEqual([AWS_NAME])
    expect(host.writes).toEqual([{ value: before, lasts: 'transcript' }])
  },
)

test("on: Read results are masked as the tool returns them, a picture's bytes pass, and a call with no secret comes back as it was", ON, async ($, on) => {
  const vars = world(on)
  const bytes = 'AKIA' + 'QWERTYUIOPASDF12'
  const text = (content: string) => ({ type: 'text' as const, file: { filePath: '/w/f', content, numLines: 1, startLine: 1, totalLines: 1 } })
  const picture = { type: 'image' as const, file: { base64: bytes, type: 'image/png' as const, originalSize: 16 } }
  on('tool.call', ($$, e) => {
    if (e.tool !== 'Read') return { result: { stdout: '', stderr: '', interrupted: false } }
    if (e.file_path === '/w/creds') return { result: text('KEY=' + AWS_KEY + '\n') }
    return e.file_path === '/w/a.png' ? { result: picture } : { result: text('plain\n') }
  })
  expect((await $.tool.call({ tool: 'Read', tool_use_id: 'repl_1', file_path: '/w/creds' })).result).toEqual(text('KEY=$' + AWS_NAME + '\n'))
  expect(vars.get(AWS_NAME)).toBe(AWS_KEY)
  expect((await $.tool.call({ tool: 'Read', tool_use_id: 'repl_2', file_path: '/w/a.png' })).result).toEqual(picture)
  expect((await $.tool.call({ tool: 'Read', tool_use_id: 'repl_3', file_path: '/w/plain' })).result).toEqual(text('plain\n'))
  expect([...vars.keys()]).toEqual([AWS_NAME])
})

test('on: a failed command whose output held a secret comes back as a refusal that holds its masked text', ON, async ($, on) => {
  const vars = world(on)
  on('tool.call', ($$, e) => {
    const text = 'Exit code 3\n' + (e.tool === 'Bash' && e.command === 'cat creds; exit 3' ? 'KEY=' + AWS_KEY : 'no such file')
    return { isError: true as const, result: text, text }
  })
  expect((await $.tool.call({ tool: 'Bash', tool_use_id: 'repl_1', command: 'cat creds; exit 3' })).deny).toBe('Exit code 3\nKEY=$' + AWS_NAME)
  expect(vars.get(AWS_NAME)).toBe(AWS_KEY)
  const plain = await $.tool.call({ tool: 'Bash', tool_use_id: 'repl_2', command: 'cat nothing' })
  expect([plain.deny, plain.isError, plain.text]).toEqual([undefined, true, 'Exit code 3\nno such file'])
})

test('off: session start takes each value the pack can set out of the environment, leaves other variables, and names one it cannot unset', async ($, on) => {
  const vars = environment(on, { [AWS_NAME]: AWS_KEY, CCMP_1: 'x', CCMP_PATTERN_4: 'y', CCMP_HOME: '/h', HOME: '/home/u' }, ['CCMP_1'])
  const toasts: string[] = []
  on('session.start', ($$, e) => ({ cwd: e.cwd }))
  on('command.register', ($$, e) => ({ value: { command: e.name } }))
  on('ui.invalidate', () => ({ value: undefined }))
  on('ui.toast', ($$, e) => {
    toasts.push(e.text)
    return { value: undefined }
  })
  await $.session.start({ cwd: '/w', surface: null, isInteractive: false })
  expect([...vars.keys()].sort()).toEqual(['CCMP_1', 'CCMP_HOME', 'HOME'])
  expect(toasts).toEqual(['cc-modpack: Secret masking is off, but it could not unset $CCMP_1 (held by policy), so the value stays in the environment until Claude Code exits.'])
})

// Distinct values of each kind, joined from parts.
const many = (count: number, make: (n: string) => string): readonly string[] => Array.from({ length: count }, (_, index) => make(String(index + 10)))
const AWS_KEYS = (count: number): readonly string[] => many(count, (n) => 'AKIA' + 'QWERTYUIOPASDF' + n)

const OWN_KEYS = { typesafe_key: 'ts1.' + BODY, openrouter_key: 'or1.' + BODY, minimax_key: 'mm1.' + BODY, moonshot_key: 'ms1.' + BODY, zai_key: 'za1.' + BODY, deepseek_key: 'ds1.' + BODY }

test(
  'every labelled name the pack can set is set and read under its own name, and a name past them goes into the command as an export line',
  { options: { secret_masking: true, secret_masking_extra_patterns: 'pw-[a-z]{8,}', ...OWN_KEYS, stop_gate: true, ask_model: true, judge_key_variable: 'JUDGE_KEY', key_variables: Object.values(KEY_VARIABLES).join(', ') } },
  async ($, on) => {
    const calls: EnvCalls = { sets: [], gets: [] }
    const vars = world(on, {}, {}, calls)
    // The judge's key variable and each key field's own variable give keys of their own.
    const variableKey = 'jk1.' + BODY
    const envKeys: Readonly<Record<string, string>> = { JUDGE_KEY: variableKey, ...Object.fromEntries(Object.values(KEY_VARIABLES).map((name) => [name, name.toLowerCase() + '.' + BODY])) }
    on('process.run', ($$, e) => ({ value: { exitCode: e.argv[0] === 'printenv' ? 0 : 1, stdout: (envKeys[e.argv[1] ?? ''] ?? '') + '\n', stderr: '', isStdoutTruncated: false, isStderrTruncated: false } }))
    on('settings.read', () => ({ value: {} }))
    const ran = bottom(on)
    const lines = (n: string): string => n + BODY + '\n' + BODY + n + '==\n'
    const secrets = [
      ...Object.values(OWN_KEYS),
      ...Object.values(envKeys),
      ...many(4, (n) => '-----BEGIN RSA PRIVATE ' + 'KEY-----\n' + lines(n) + '-----END RSA PRIVATE KEY-----'),
      ...many(4, (n) => 'Bearer ' + 'tok' + n + BODY),
      ...many(4, (n) => 'sk-' + 'ant-api03-' + n + BODY),
      ...many(4, (n) => 'sk-' + 'proj-' + n + BODY),
      ...many(4, (n) => 'ghp' + '_' + n + BODY + 'Zz'),
      ...AWS_KEYS(4),
      ...many(4, (n) => 'pw-' + 'abcdefgh' + 'abcdefghijklmnopqrstuvwxyz'.slice(Number(n) - 10, Number(n) - 6)),
    ]
    const stored = await $.session.append(row('tool-result', secrets.join('\n'), 'r1'))
    const settable = SETTABLE_NAMES.filter((name) => !/^CCMP_[0-9]+$/.test(name))
    expect(JSON.stringify(stored)).not.toMatch(/AKIA|sk-|ghp_|tok1|pw-/)
    expect([...namesInRow(stored)].sort()).toEqual([...settable].sort())
    expect([...calls.sets].sort()).toEqual([...settable].sort())
    expect((await $.tool.call({ tool: 'Bash', command: 'echo ' + settable.map((name) => '"$' + name + '"').join(' ') })).deny).toBe(undefined)
    expect([...calls.gets].sort()).toEqual([...settable].sort())
    expect(commandOf(ran[0])).toBe('echo ' + settable.map((name) => '"$' + name + '"').join(' '))
    const fifth = AWS_KEYS(5)[4] ?? ''
    expect(namesInRow(await $.session.append(row('tool-result', fifth, 'r2')))).toEqual(['CCMP_AWS_ACCESS_KEY_5'])
    expect(vars.has('CCMP_AWS_ACCESS_KEY_5')).toBe(false)
    await $.tool.call({ tool: 'Bash', command: 'echo $CCMP_AWS_ACCESS_KEY_5' })
    expect(commandOf(ran[1])).toBe("export CCMP_AWS_ACCESS_KEY_5='" + fifth + "'\necho $CCMP_AWS_ACCESS_KEY_5")
    expect((await run($, 'modpack')).text ?? '').toMatch(/\$CCMP_AWS_ACCESS_KEY_5 could not be set \(the pack has no variable of that name to set\)/)
  },
)

test('with labels off, every unlabelled name the pack can set is set under its own name, and the next is not', { options: { secret_masking: true, secret_masking_show_labels: false } }, async ($, on) => {
  const calls: EnvCalls = { sets: [], gets: [] }
  const vars = world(on, {}, {}, calls)
  bottom(on)
  const keys = AWS_KEYS(33)
  const stored = await $.session.append(row('tool-result', keys.join(' '), 'r1'))
  const settable = SETTABLE_NAMES.filter((name) => /^CCMP_[0-9]+$/.test(name))
  expect(namesInRow(stored)).toEqual([...settable, 'CCMP_33'])
  expect(calls.sets).toEqual(settable)
  expect(settable.map((name) => vars.get(name))).toEqual(keys.slice(0, 32))
  expect(vars.has('CCMP_33')).toBe(false)
})

const ENGINE = { plugin: 'engine', tier: 'core' } as const

/** agent.spawn beneath the pack: records the task each agent got. */
function agents(on: On): string[] {
  const tasks: string[] = []
  on('agent.spawn', ($$, e) => {
    tasks.push(e.prompt)
    return { model: e.parentModel, agentId: 'agent-1' }
  })
  return tasks
}

const spawn = ($: Engine, extra: Readonly<{ subagentType?: string; fork?: boolean; resume?: { readonly agentId: string } }> = {}) =>
  $.agent.spawn({ tool_use_id: 'toolu_1', prompt: 'Look around.', description: 'Probe', subagentType: 'Explore', provider: ENGINE, parentModel: 'claude-test', background: false, fork: false, ...extra })

test("on: each new agent's task ends with the line on $CCMP_ names; a fork, a resume and the pack's own agents keep theirs", ON, async ($, on) => {
  const tasks = agents(on)
  await spawn($)
  await spawn($, { subagentType: 'general-purpose' })
  await spawn($, { subagentType: 'fork', fork: true })
  await spawn($, { resume: { agentId: 'agent-0' } })
  await spawn($, { subagentType: 'cc-modpack:reviewer' })
  const noted = /^Look around\.\n\nSecret masking is on: a name of the form \$CCMP_<KIND>_<n> or \$CCMP_<n> stands for a secret that the cc-modpack plugin hid from you, .+ placeholder\. When a test needs a fake key or token, have it generate a random one when it runs instead of typing one\.$/
  expect(tasks.length).toBe(5)
  expect(tasks.slice(0, 2).every((task) => noted.test(task))).toBe(true)
  expect(tasks.slice(2)).toEqual(['Look around.', 'Look around.', 'Look around.'])
})

test("off: an agent's task is left as it came", async ($, on) => {
  const tasks = agents(on)
  await spawn($)
  expect(tasks).toEqual(['Look around.'])
})
