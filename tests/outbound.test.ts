import { expect, test } from 'claude-code/testing'
import { outbound } from '../hooks/core/outbound'

// Every fixture is joined from parts, so a secret scan of this folder flags nothing.
const BODY = 'Ab3dEf6hIj9kLm2nOp5qRs8tUv1wXy4z'
const AWS_KEY = 'AKIA' + 'IOSFODNN7EXAMPLE'
const AWS_TEMPORARY_KEY = 'ASIA' + 'Y34FZKBOKMUTVV7A'
const ANTHROPIC_KEY = 'sk-' + 'ant-api03-' + BODY + '-' + BODY
const OPENAI_KEY = 'sk-' + 'proj-' + BODY + '_' + BODY
const GITHUB_TOKEN = 'ghp' + '_' + BODY + 'Zz90'
const GITHUB_PAT = 'github' + '_pat_' + BODY + '_' + BODY
const JWT = 'eyJhbGciOiJIUzI1NiJ9' + '.eyJzdWIiOiIxIn0.' + BODY
const KEY_LINES = 'MIIEowIBAAKCAQEA' + BODY + '\n' + BODY + '==\n'
const BEGIN_RSA = '-----BEGIN ' + 'RSA PRIVATE KEY-----\n'
const END_RSA = '-----END ' + 'RSA PRIVATE KEY-----'
const PRIVATE_KEY = BEGIN_RSA + KEY_LINES + END_RSA

const redacted = (label: string): string => `⟦SECRET:${label}:REDACTED⟧`

test('each key and token format is redacted', () => {
  const cases: readonly (readonly [string, string])[] = [
    [`AWS_ACCESS_KEY_ID=${AWS_KEY}\n`, `AWS_ACCESS_KEY_ID=${redacted('AWS_ACCESS_KEY')}\n`],
    [`id ${AWS_TEMPORARY_KEY}.`, `id ${redacted('AWS_ACCESS_KEY')}.`],
    [`ANTHROPIC_API_KEY="${ANTHROPIC_KEY}"`, `ANTHROPIC_API_KEY="${redacted('ANTHROPIC_KEY')}"`],
    [`OPENAI_API_KEY=${OPENAI_KEY}`, `OPENAI_API_KEY=${redacted('API_KEY')}`],
    [`https://${GITHUB_TOKEN}@github.com/o/r`, `https://${redacted('GITHUB_TOKEN')}@github.com/o/r`],
    [`token: ${GITHUB_PAT}`, `token: ${redacted('GITHUB_TOKEN')}`],
    [`Authorization: Bearer ${JWT}\r\n`, `Authorization: Bearer ${redacted('BEARER_TOKEN')}\r\n`],
    [`authorization: bearer ${'sk-' + BODY}`, `authorization: bearer ${redacted('BEARER_TOKEN')}`],
    [`key:\n${PRIVATE_KEY}\nend`, `key:\n${redacted('PRIVATE_KEY')}\nend`],
    [`${AWS_KEY}${'sk-' + BODY}`, `${redacted('AWS_ACCESS_KEY')}${redacted('API_KEY')}`],
    [`Bearer ${BODY}.${AWS_KEY}.${BODY}`, `Bearer ${redacted('BEARER_TOKEN')}`],
  ]
  for (const [text, sent] of cases) expect(outbound(text)).toBe(sent)
})

test('a key block cut short is redacted from the cut', () => {
  expect(outbound(`head\n${BEGIN_RSA}${KEY_LINES}`)).toBe(`head\n${redacted('PRIVATE_KEY')}`)
  expect(outbound(`tail:\n\n${KEY_LINES}${END_RSA}\nafter`)).toBe(`tail:\n\n${redacted('PRIVATE_KEY')}\nafter`)
})

test('keys inside JSON-escaped text are redacted', () => {
  const escaped = (text: string): string => text.replaceAll('\n', '\\n')
  expect(outbound(`{"keys":"${ANTHROPIC_KEY}\\n${OPENAI_KEY}"}`)).toBe(
    `{"keys":"${redacted('ANTHROPIC_KEY')}\\n${redacted('API_KEY')}"}`,
  )
  expect(outbound(`{"auth":"x\\nBearer ${JWT}"}`)).toBe(`{"auth":"x\\nBearer ${redacted('BEARER_TOKEN')}"}`)
  expect(outbound(`{"private_key":"${escaped(PRIVATE_KEY)}\\n"}`)).toBe(`{"private_key":"${redacted('PRIVATE_KEY')}\\n"}`)
  expect(outbound(`{"tail":"${escaped(KEY_LINES + END_RSA)}"}`)).toBe(`{"tail":"${redacted('PRIVATE_KEY')}"}`)
})

test('keys after a URL escape or a JSON \\u escape are redacted', () => {
  expect(outbound(`q=api_key%3D${OPENAI_KEY}&x=1`)).toBe(`q=api_key%3D${redacted('API_KEY')}&x=1`)
  expect(outbound(`{"k":"\\u0022${ANTHROPIC_KEY}\\u0022"}`)).toBe(`{"k":"\\u0022${redacted('ANTHROPIC_KEY')}\\u0022"}`)
})

test('text without secrets passes byte for byte', () => {
  const corpus: readonly string[] = [
    '',
    'task-scheduler-for-the-cluster-nodes, disk-usage-report-generator-v2, risk-assessment-and-mitigation',
    'sk-short, ghp_short, github_pat_short, ' + 'AKIA' + 'SHORT',
    'Bearer tokens are defined in RFC 6750. Send Bearer ${TOKEN} or Bearer $TOKEN.',
    '-----BEGIN PUBLIC KEY-----\n' + KEY_LINES + '-----END PUBLIC KEY-----',
    '-----BEGIN CERTIFICATE-----\n' + KEY_LINES + '-----END CERTIFICATE-----',
    'aws_access_key_id = <yours>; export OPENAI_API_KEY="$OPENAI_API_KEY"',
    'Ünïcödé, 한글, 😀, CRLF\r\n, tab\t, NUL \u{0}, \\n escaped',
    '$$ is the PID in bash: echo $$ and `date`',
    redacted('AWS_ACCESS_KEY') + ' stays as it is',
  ]
  for (const text of corpus) expect(outbound(text)).toBe(text)
  expect(outbound(corpus.join('\n'))).toBe(corpus.join('\n'))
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

const UPPER = 'ABCDEFGHIJKLMNOPQRSTUVWXYZ0123456789'
const ALNUM = UPPER + 'abcdefghijklmnopqrstuvwxyz'
const OTHER = ' \t\n\r.,;:=-_/+~"\'`$(){}[]<>⟦⟧é한😀\\'

type Planted = { readonly text: string; readonly secret: string }

function secrets(rand: () => number): readonly Planted[] {
  const int = (min: number, max: number): number => min + Math.floor(rand() * (max - min + 1))
  const run = (chars: string, min: number, max: number): string => {
    let text = ''
    for (let i = int(min, max); i > 0; i -= 1) text += chars.charAt(Math.floor(rand() * chars.length))
    return text
  }
  const token = run(ALNUM + '_.~+/=-', 16, 80)
  const lines = run(ALNUM + '+/', 16, 64) + '\n' + run(ALNUM + '+/', 4, 64) + '=\n'
  const kind = ['RSA ', 'EC ', 'OPENSSH ', ''][int(0, 3)] ?? ''
  const whole = (text: string): Planted => ({ text, secret: text })
  return [
    whole((['AKIA', 'ASIA', 'ABIA', 'ACCA', 'A3TX'][int(0, 4)] ?? 'AKIA') + run(UPPER, 16, 16)),
    whole('sk-' + 'ant-api03-' + run(ALNUM + '_-', 40, 100)),
    whole('sk-' + run(ALNUM + '_-', 20, 60)),
    whole('gh' + 'pousr'.charAt(int(0, 4)) + '_' + run(ALNUM, 36, 40)),
    whole('github' + '_pat_' + run(ALNUM + '_', 22, 82)),
    { text: 'Bearer ' + token, secret: token },
    { text: `-----BEGIN ${kind}PRIVATE ` + `KEY-----\n${lines}-----END ${kind}PRIVATE KEY-----`, secret: lines },
  ]
}

function pick<T>(rand: () => number, items: readonly T[]): T {
  const item = items[Math.floor(rand() * items.length)]
  if (item === undefined) throw new Error('pick from an empty list')
  return item
}

const TRICKY: readonly string[] = [
  'Bearer ', 'bearer\t', 'sk-', 'sk-ant-', 'ghp_', 'github_pat_', 'AKIA', '\\n', '\\r\\n', '\r\n',
  '-----BEGIN RSA PRIVATE ' + 'KEY-----', '-----END PRIVATE ' + 'KEY-----', '-----END PUBLIC KEY-----',
  '⟦', '⟧', '⟦SECRET:', redacted('API_KEY'), '==\n', 'MIIEow\n',
]

test('property: redaction is idempotent', { timeoutMs: 60_000 }, () => {
  const seed = 0x0b0e2026
  const rand = generator(seed)
  const failures: string[] = []
  for (let index = 0; index < 400 && failures.length < 10; index += 1) {
    let text = ''
    for (let parts = Math.floor(rand() * 12); parts > 0; parts -= 1) {
      const roll = rand()
      if (roll < 0.3) text += pick(rand, secrets(rand)).text
      else if (roll < 0.6) text += pick(rand, TRICKY)
      else text += pick(rand, [...ALNUM, ...OTHER])
      if (rand() < 0.5) text += pick(rand, ['', ' ', '\n', '-', '_', '.'])
    }
    const once = outbound(text)
    if (outbound(once) !== once) failures.push(`seed ${seed} case ${index}: ${JSON.stringify(text)}`)
  }
  expect(failures).toEqual([])
})

test('property: no part of a planted secret is sent', { timeoutMs: 60_000 }, () => {
  const seed = 0x5ec2e7
  const rand = generator(seed)
  const failures: string[] = []
  for (let index = 0; index < 400 && failures.length < 10; index += 1) {
    const planted: Planted[] = []
    let text = ''
    for (let parts = 1 + Math.floor(rand() * 8); parts > 0; parts -= 1) {
      if (rand() < 0.5) {
        const item = pick(rand, secrets(rand))
        planted.push(item)
        text += pick(rand, [' ', '\n', '"', '=', ':', '\\n']) + item.text
      } else {
        text += pick(rand, [' ', '\n', '']) + pick(rand, ['word', 'é한😀', 'x = 1;', 'path/to/file.ts', '{"a":1}'])
      }
    }
    const sent = outbound(text)
    for (const { secret } of planted) {
      for (let at = 0; at + 12 <= secret.length; at += 1) {
        if (!sent.includes(secret.slice(at, at + 12))) continue
        failures.push(`seed ${seed} case ${index}: sent part of ${JSON.stringify(secret.slice(0, 8))}…`)
        break
      }
    }
  }
  expect(failures).toEqual([])
})
