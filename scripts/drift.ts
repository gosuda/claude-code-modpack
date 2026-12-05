// Checks that plugin.json has the name the hooks use and declares exactly the
// fields features.ts and config.ts expect, in order, with defaults config.ts
// parses the same way.
// It runs under bun, because `claude plugin test` has no $.config.list.
import * as v from '../hooks/vendor/valibot/index.mjs'
import { RE2JS } from '../hooks/vendor/re2js/index.js'
import { FEATURES, GROUPS, PLUGIN, VERSION } from '../hooks/core/features'
import { parse, refusal } from '../hooks/core/config'

const title = v.pipe(v.string(), v.minLength(1))
const description = v.pipe(v.string(), v.minLength(1), v.check((text) => !text.includes('\n'), 'must be one line'))
const Field = v.variant('type', [
  v.strictObject({ type: v.literal('boolean'), title, description, default: v.boolean() }),
  v.strictObject({ type: v.literal('number'), title, description, default: v.number() }),
  v.strictObject({
    type: v.literal('string'),
    title,
    description,
    default: v.string(),
    options: v.optional(v.array(v.string())),
    sensitive: v.optional(v.literal(true)),
  }),
])
const Manifest = v.object({ name: v.string(), version: v.string(), userConfig: v.record(v.string(), Field) })

const read = v.safeParse(Manifest, await Bun.file(new URL('../.claude-plugin/plugin.json', import.meta.url)).json())
if (!read.success) {
  for (const issue of read.issues) console.log(`plugin.json ${(issue.path ?? []).map((item) => String(item.key)).join('.')}: ${issue.message}`)
  console.log('DRIFT CHECK FAILED')
  process.exit(1)
}
const fields = read.output.userConfig
const problems: string[] = []
if (read.output.name !== PLUGIN) problems.push(`plugin.json name is "${read.output.name}", but the hooks use "${PLUGIN}"`)
if (read.output.version !== VERSION) problems.push(`plugin.json version is "${read.output.version}", but the hooks send "${VERSION}"`)

// Key fields come first, so /plugin configure shows them first (docs/spikes.md S4d).
const secrets = [...new Set(Object.values(GROUPS).flatMap((group): readonly string[] => group.secrets))]
const expected: string[] = [...secrets]
const seenGroups = new Set<string>()
for (const feature of FEATURES) {
  expected.push(feature.id, ...feature.settings)
  for (const group of feature.groups) {
    if (seenGroups.has(group)) continue
    seenGroups.add(group)
    expected.push(...GROUPS[group].settings)
  }
}
const keys = Object.keys(fields)
const at = expected.findIndex((key, index) => keys[index] !== key)
if (at >= 0 || keys.length !== expected.length) {
  const index = at >= 0 ? at : expected.length
  problems.push(`field ${index + 1} is ${keys[index] ?? 'missing'}, expected ${expected[index] ?? 'no more fields'}`)
}

const labels = new Map<string, string>(FEATURES.map((feature) => [feature.id, feature.label]))
const defaults: Record<string, unknown> = {}
for (const [key, field] of Object.entries(fields)) {
  defaults[key] = field.default
  const isSecret = secrets.includes(key)
  if ((field.type === 'string' && field.sensitive === true) !== isSecret) problems.push(`${key}: sensitive flag wrong`)
  const label = labels.get(key)
  if (label !== undefined) {
    if (field.type !== 'boolean' || field.default !== false) problems.push(`${key}: a switch must be a boolean that defaults to false`)
    if (field.title !== label) problems.push(`${key}: title "${field.title}" differs from label "${label}"`)
  }
  if (field.type === 'string' && field.options !== undefined) {
    if (!field.options.includes(field.default)) problems.push(`${key}: default is not among options`)
    for (const option of field.options) {
      if (refusal({}, key, option) !== undefined) problems.push(`${key}: config refuses option ${option}`)
    }
    if (refusal({}, key, '__not_an_option__') === undefined) problems.push(`${key}: config takes a value outside options`)
  }
  const refused = refusal({}, key, field.default)
  if (refused !== undefined) problems.push(`${key}: config refuses the manifest default: ${refused}`)
}

const print = (value: unknown): string =>
  JSON.stringify(value, (_key, item: unknown) => (item instanceof RE2JS ? item.pattern() : item))
const fromManifest = parse(defaults)
if (fromManifest.issues.length > 0) problems.push(`manifest defaults raise issues: ${print(fromManifest.issues)}`)
if (print(fromManifest.config) !== print(parse({}).config)) problems.push('manifest and code defaults parse differently')
const allOn = Object.fromEntries(FEATURES.map((feature) => [feature.id, true]))
const on = parse({ ...defaults, ...allOn })
if (on.issues.length > 0) problems.push(`all switches on raise issues: ${print(on.issues)}`)
if (print(on.config) !== print(parse(allOn).config)) problems.push('all on: manifest and code defaults parse differently')

if (problems.length > 0) {
  console.log(problems.join('\n'))
  console.log('DRIFT CHECK FAILED')
  process.exit(1)
}
console.log(`drift check ok: ${keys.length} fields, ${FEATURES.length} switches, ${secrets.length} secrets`)
