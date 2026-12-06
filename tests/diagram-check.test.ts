import type { On, ProcessRunResult } from 'claude-code'
import { expect, mock, test, type Engine, type Plugin } from 'claude-code/testing'
import { afterEdit, engineOf, readInput, refusal, report, verdict, widthLine } from '../hooks/features/diagram-check.lib'
import { NARROW_COLUMNS } from '../hooks/features/diagrams.lib'

const TOOL = 'mcp__cc-modpack__check_diagram'
const ON = { diagrams: true, diagram_check: true } as const
const FILES_ON = { ...ON, diagram_check_written_files: true } as const

// Real d2 0.10.1 answers, from d2 validate --json - (docs/spikes.md S13).
const BROKEN = 'a -> b\nc: {\n  d\n'
const VALIDATE_BROKEN =
  '{"format_version":"1.0","valid":false,"error_count":1,"warning_count":0,"diagnostics":[{"severity":"error","file":"-","line":2,"column":4,"end_line":4,"end_column":1,"message":"maps must be terminated with }"}]}'
const CLEAN = 'a -> b\nb -> c\n'
const VALIDATE_CLEAN = '{"format_version":"1.0","valid":true,"error_count":0,"warning_count":0,"diagnostics":[]}'
const IMPORTS = 'a -> b\nz: @other\n'
const VALIDATE_IMPORTS =
  '{"format_version":"1.0","valid":false,"error_count":1,"warning_count":0,"diagnostics":[{"severity":"error","file":"-","line":2,"column":4,"end_line":2,"end_column":10,"message":"failed to import \\"other.d2\\": localfile: access denied: local-file access is disabled"}]}'
// d2's markup for three shapes and two edges, cut to what the count reads.
const SVG_3_2 = '<svg><g class="shape"/><g class="shape"/><g class="shape"/><path class="connection stroke-B1"/><path class="connection stroke-B1"/></svg>'
// d2's text drawing of three shapes side by side takes 19 columns, and WIDE's long label 100.
const TEXT_3 = '┌───┐  ┌───┐  ┌───┐\n│ a │  │ b │  │ c │\n└───┘  └───┘  └───┘\n'
const WIDE = 'a: "' + 'x'.repeat(96) + '"\n'
const TEXT_WIDE = '┌' + '─'.repeat(98) + '┐\n│ ' + 'x'.repeat(96) + ' │\n└' + '─'.repeat(98) + '┘\n'
const ENOENT = 'ENOENT: Executable not found in $PATH: "d2"'
const ERROR_LINE = 'error at 2:4: maps must be terminated with }'

const ran = (stdout: string, exitCode = 0): ProcessRunResult => ({ exitCode, stdout, stderr: '', isStdoutTruncated: false, isStderrTruncated: false })

/** A d2 that answers validate by the source it is given, renders SVG_3_2 and draws TEXT_3 (TEXT_WIDE for WIDE); or, missing, refuses to start. Records each source it read, and each layout a drawing asked for. */
function d2(on: On, options: { readonly missing?: boolean } = {}): string[] & { layouts: string[] } {
  const read: string[] & { layouts: string[] } = Object.assign([], { layouts: [] })
  on('process.run', ($$, e) => {
    const source = e.init?.stdin ?? ''
    read.push(source)
    if (options.missing === true) return { deny: ENOENT }
    if (e.argv.includes('txt')) {
      read.layouts.push(e.argv[e.argv.indexOf('--layout') + 1] ?? '')
      return { value: ran(source === WIDE ? TEXT_WIDE : TEXT_3) }
    }
    if (!e.argv.includes('validate')) return { value: ran(SVG_3_2) }
    // An unclosed map stands for any broken source; d2 reports BROKEN's error.
    if (source.includes('{') && !source.includes('}')) return { value: ran(VALIDATE_BROKEN, 1) }
    if (source === IMPORTS) return { value: ran(VALIDATE_IMPORTS, 1) }
    return { value: ran(VALIDATE_CLEAN) }
  })
  return read
}

/** The engine beneath the pack at session start and /modpack, recording each tool registered. */
function floor(on: On, registeredAs?: (name: string) => string): { readonly name: string; readonly spec: Readonly<Record<string, unknown>> }[] {
  const registered: { readonly name: string; readonly spec: Readonly<Record<string, unknown>> }[] = []
  on('session.start', ($$, e) => ({ cwd: e.cwd }))
  on('command.register', ($$, e) => ({ value: { command: e.name } }))
  on('tool.register', ($$, e) => {
    registered.push({ name: e.name, spec: e })
    return { value: { tool: registeredAs === undefined ? 'mcp__cc-modpack__' + e.name : registeredAs(e.name) } }
  })
  on('settings.read', () => ({ value: {} }))
  mock.env(on, {})
  return registered
}

/** The tools beneath the pack: each call that reaches them is recorded and answered. */
function tools(on: On): string[] {
  const ranTools: string[] = []
  on('tool.run', ($$, e) => {
    ranTools.push(e.tool)
    return { result: 'ran' }
  })
  return ranTools
}

/** A file system holding one file. */
function files(on: On, path: string, text: string): void {
  on('fs.read', ($$, e) => (e.path === path ? { value: text } : { deny: 'ENOENT: no such file ' + e.path }))
}

const start = ($: Engine) => $.session.start({ cwd: '/tmp/modpack-test', surface: null, isInteractive: false })
const checkDiagram = ($: Engine, engine: string, source: unknown) => $.tool.call({ tool: TOOL, engine, source })
const write = ($: Engine, file_path: string, content: string) => $.tool.call({ tool: 'Write', file_path, content })
const modpack = async ($: Engine): Promise<string> =>
  (await $.command.run({ command: 'modpack', args: '', origin: { kind: 'composer' }, presentation: { isFullscreen: false, columns: 200 } })).text ?? ''
const row = (text: string): RegExp => new RegExp('\\n {2}Diagram check +' + text.replace(/[.*+?^${}()|[\]\\]/g, '\\$&') + '\\n')

// Off.

for (const [why, options] of [
  ['Diagram check is off', { diagrams: true, diagram_check_written_files: true }],
  ['Diagrams is off, so Diagram check counts as off', { diagram_check: true, diagram_check_written_files: true }],
] as const) {
  test('off when ' + why + ': nothing is registered, so no tool is served and no file is checked', { options }, async ($, on) => {
    const registered = floor(on)
    const read = d2(on)
    const ranTools = tools(on)
    files(on, '/w/flow.d2', CLEAN)
    await start($)
    expect(registered).toEqual([])
    expect((await write($, '/w/broken.d2', BROKEN)).deny).toBe(undefined)
    expect((await $.tool.call({ tool: 'Edit', file_path: '/w/flow.d2', old_string: 'b -> c\n', new_string: 'c: {\n' })).deny).toBe(undefined)
    // A call of the tool reaches the engine beneath, as a call of any tool no hook serves.
    expect(await checkDiagram($, 'd2', BROKEN)).toEqual({ result: 'ran' })
    expect(ranTools).toEqual(['Write', 'Edit', TOOL])
    expect(read).toEqual([])
  })
}

// check_diagram.

test('on: session start registers check_diagram, read-only, with its schema in the prompt', { options: ON }, async ($, on) => {
  const registered = floor(on)
  d2(on)
  await start($)
  expect(registered.map(({ name }) => name)).toEqual(['check_diagram'])
  const spec = registered[0]?.spec ?? {}
  expect(spec['isDeferred']).toBe(false)
  expect(spec['isReadOnly']).toBe(true)
  expect(spec['inputSchema']).toEqual({
    type: 'object',
    properties: {
      engine: { type: 'string', enum: ['d2', 'nomnoml'], description: 'The diagram language.' },
      source: { type: 'string', description: 'The whole diagram source, as it would be shown or written.' },
    },
    required: ['engine', 'source'],
    additionalProperties: false,
  })
  expect(await modpack($)).toMatch(row('on'))
})

test('check_diagram returns a seeded D2 syntax error at its line and column, as text', { options: ON }, async ($, on) => {
  const read = d2(on)
  expect(await checkDiagram($, 'd2', BROKEN)).toEqual({ result: 'D2: 1 error, no warnings.\n' + ERROR_LINE })
  // An error stops the check before the counting render.
  expect(read).toEqual([BROKEN])
})

test('check_diagram gives warnings, then the shape and edge counts and the text drawing width of a clean D2 diagram', { options: ON }, async ($, on) => {
  const read = d2(on)
  expect(await checkDiagram($, 'd2', CLEAN)).toEqual({ result: 'D2: no errors, no warnings.\n3 shapes, 2 edges.\n' + widthLine(19) })
  expect(read).toEqual([CLEAN, CLEAN, CLEAN])
  expect(read.layouts).toEqual(['dagre'])
})

test("check_diagram says when a D2 diagram's text drawing is too wide for a reply, laid out as Diagrams lays it out", { options: { ...ON, diagrams_d2_layout: 'elk' } }, async ($, on) => {
  const read = d2(on)
  const { result } = await checkDiagram($, 'd2', WIDE)
  expect(result).toBe('D2: no errors, no warnings.\n3 shapes, 2 edges.\n' + widthLine(100))
  expect(result).toContain('Too wide: the text drawing is 100 columns wide, over the 76 a reply column leaves')
  expect(read.layouts).toEqual(['elk'])
})

test('check_diagram checks nomnoml in this process', { options: ON }, async ($, on) => {
  const read = d2(on)
  expect(await checkDiagram($, 'nomnoml', '[a] -> [b]\n[b] -> [c]\n')).toEqual({ result: 'nomnoml: no errors, no warnings.\n3 shapes, 2 edges.' })
  const broken = await checkDiagram($, 'nomnoml', '[a] -> [b]\n[b]] -> [c]\n')
  expect(broken.result).toMatch(/^nomnoml: 1 error, no warnings\.\nerror at 2:\d+: .*unreliable column/)
  expect(read).toEqual([])
})

test('check_diagram refuses an input it cannot read, with the reason', { options: ON }, async ($, on) => {
  const read = d2(on)
  // A deny at tool.run is the call's error, as a tool's own.
  const refused = async (engine: string, source: unknown) => {
    const answer = await checkDiagram($, engine, source)
    return [answer.isError, answer.text]
  }
  expect(await refused('mermaid', 'graph TD')).toEqual([true, 'check_diagram: engine must be "d2" or "nomnoml"'])
  expect(await refused('d2', 42)).toEqual([true, 'check_diagram: source must be the diagram source as a string'])
  expect(read).toEqual([])
})

test('check_diagram without d2 says it did not check, and /modpack shows the receipt', { options: ON }, async ($, on) => {
  floor(on)
  d2(on, { missing: true })
  const reason = 'd2 is not on PATH: install D2 to check and draw D2 diagrams'
  expect(await checkDiagram($, 'd2', CLEAN)).toEqual({ result: 'D2: not checked. ' + reason })
  expect(await modpack($)).toMatch(row('on, fell back: check_diagram could not check a d2 diagram: ' + reason))
})

test('check_diagram says where d2 stopped at an import it may not read', { options: ON }, async ($, on) => {
  d2(on)
  expect(await checkDiagram($, 'd2', IMPORTS)).toEqual({
    result:
      'D2: no errors, no warnings.\n' +
      'Not checked past its imports: the check reads no local files, so d2 checked nothing past 1 import.\n' +
      'import at 2:4: failed to import "other.d2": localfile: access denied: local-file access is disabled',
  })
})

test('a tool registered under another name leaves a receipt', { options: ON }, async ($, on) => {
  floor(on, (name) => 'mcp__plugin_cc-modpack__' + name)
  await start($)
  expect(await modpack($)).toMatch(
    row('on, fell back: the tool registered as mcp__plugin_cc-modpack__check_diagram, not ' + TOOL + ', so no hook serves it and /config cannot hide it'),
  )
})

// The test's $ has no tool.list, and a test's own hooks make no call, so a plugin beside the pack asks for the list.
const LISTER: Plugin = {
  name: 'lister',
  register(on) {
    on('command.run', { command: 'list-tools' }, async ($) => ({ text: (await $.tool.list()).map((tool) => tool.name).join(',') }))
  },
}

for (const [isOn, options] of [
  [true, ON],
  [false, { diagrams: true }],
] as const) {
  test('the tool list ' + (isOn ? 'shows' : 'hides') + ' check_diagram while Diagram check is ' + (isOn ? 'on' : 'off'), { options, plugins: [LISTER] }, async ($, on) => {
    on('tool.list', {}, () => ({ value: [TOOL, 'Bash'].map((name) => ({ name, description: name, mcp: name !== 'Bash' })) }))
    const listed = await $.command.run({ command: 'list-tools', args: '', origin: { kind: 'composer' }, presentation: { isFullscreen: false, columns: 100 } })
    expect(listed.text).toBe(isOn ? TOOL + ',Bash' : 'Bash')
  })
}

// The file check.

test('the file check is off by default: a broken .d2 Write runs and d2 never runs', { options: ON }, async ($, on) => {
  const read = d2(on)
  const ranTools = tools(on)
  expect((await write($, '/w/broken.d2', BROKEN)).deny).toBe(undefined)
  expect(ranTools).toEqual(['Write'])
  expect(read).toEqual([])
})

test('the file check refuses a broken .d2 Write with its errors, and the fixed one lands', { options: FILES_ON }, async ($, on) => {
  const read = d2(on)
  const ranTools = tools(on)
  expect(await write($, '/w/arch.d2', BROKEN)).toEqual({
    deny:
      'Refused by Diagram check: after this Write, /w/arch.d2 would hold a D2 diagram with 1 error.\n' +
      ERROR_LINE +
      '\nThe whole file is checked as it would be after the call. Fix every error in one call, or check the source with check_diagram first.',
  })
  expect(ranTools).toEqual([])
  expect((await write($, '/w/arch.D2', CLEAN)).deny).toBe(undefined)
  expect(ranTools).toEqual(['Write'])
  expect(read.slice(0, 2)).toEqual([BROKEN, CLEAN])
})

test('the file check refuses a broken .nomnoml Write and checks no other file', { options: FILES_ON }, async ($, on) => {
  const read = d2(on)
  const ranTools = tools(on)
  expect((await write($, '/w/classes.nomnoml', '[a] -> [b]\n[b]] -> [c]\n')).deny).toMatch(/^Refused by Diagram check: after this Write, \/w\/classes\.nomnoml would hold a nomnoml diagram with 1 error\.\nerror at 2:/)
  for (const path of ['/w/notes.md', '/w/arch.d2.bak', '/w/d2']) expect((await write($, path, BROKEN)).deny).toBe(undefined)
  expect(ranTools).toEqual(['Write', 'Write', 'Write'])
  expect(read).toEqual([])
})

test('the file check reads an Edit as the file would be after it, replace_all included', { options: FILES_ON }, async ($, on) => {
  const read = d2(on)
  const ranTools = tools(on)
  files(on, '/w/arch.d2', 'a -> b\nb -> c\nc -> a\n')
  const edit = (old_string: string, new_string: string, replace_all?: boolean) =>
    $.tool.call(replace_all === undefined ? { tool: 'Edit', file_path: '/w/arch.d2', old_string, new_string } : { tool: 'Edit', file_path: '/w/arch.d2', old_string, new_string, replace_all })
  expect((await edit('c -> a', 'c -> {')).deny).toMatch(/^Refused by Diagram check: after this Edit, \/w\/arch\.d2 would hold a D2 diagram/)
  expect((await edit('b', 'x', true)).deny).toBe(undefined)
  // A replacement goes in as written: "$&" is no replace pattern.
  expect((await edit('c -> a', 'c -> "$&"')).deny).toBe(undefined)
  expect(read.filter((source, index) => read.indexOf(source) === index)).toEqual([
    'a -> b\nb -> c\nc -> {\n',
    'a -> x\nx -> c\nc -> a\n',
    'a -> b\nb -> c\nc -> "$&"\n',
  ])
  expect(ranTools).toEqual(['Edit', 'Edit'])
})

test('an Edit that creates a file is checked as its new_string', { options: FILES_ON }, async ($, on) => {
  const read = d2(on)
  tools(on)
  files(on, '/w/other.d2', 'x')
  expect((await $.tool.call({ tool: 'Edit', file_path: '/w/new.d2', old_string: '', new_string: BROKEN })).deny).toMatch(/^Refused by Diagram check/)
  expect(read).toEqual([BROKEN])
})

test('a file check that cannot run lets the write through and leaves a receipt in /modpack', { options: FILES_ON }, async ($, on) => {
  floor(on)
  d2(on, { missing: true })
  const ranTools = tools(on)
  files(on, '/w/arch.d2', CLEAN)
  expect((await write($, '/w/arch.d2', BROKEN)).deny).toBe(undefined)
  // An Edit whose old_string is not in the file is not known, so it goes on to Edit itself.
  expect((await $.tool.call({ tool: 'Edit', file_path: '/w/arch.d2', old_string: 'q -> r', new_string: 'q' })).deny).toBe(undefined)
  expect(ranTools).toEqual(['Write', 'Edit'])
  expect(await modpack($)).toMatch(
    row(
      'on, fell back: a Write of a d2 file went through unchecked: d2 is not on PATH: install D2 to check and draw D2 diagrams; ' +
        'an Edit of a d2 file went through unchecked: its old_string is not in the file as written',
    ),
  )
})

test('a .d2 Write that imports a file, or holds a masked secret, goes through unchecked with a receipt', { options: FILES_ON }, async ($, on) => {
  floor(on)
  const read = d2(on)
  const ranTools = tools(on)
  expect((await write($, '/w/imports.d2', IMPORTS)).deny).toBe(undefined)
  // d2 reads ${CCMP_…} as an undefined variable, and Secret masking writes the value there beneath this hook.
  expect((await write($, '/w/secret.d2', 'a: x${CCMP_AWS_ACCESS_KEY_1}y\n')).deny).toBe(undefined)
  expect(ranTools).toEqual(['Write', 'Write'])
  expect(read).toEqual([IMPORTS])
  expect(await modpack($)).toMatch(
    row(
      'on, fell back: a Write of a d2 file went through unchecked: it imports a file, and the check reads no local files; ' +
        'a Write of a d2 file went through unchecked: it holds a masked secret, which the check cannot see',
    ),
  )
})

// Pure logic.

test('engineOf reads the extension alone, in any case', () => {
  expect(['/a/b.d2', 'B.D2', 'c.nomnoml', 'C.NoMnOmL', 'd2', 'x.d2.bak', 'x.mmd', 'nomnoml'].map(engineOf)).toEqual(['d2', 'd2', 'nomnoml', 'nomnoml', null, null, null, null])
})

test('afterEdit: the file as Edit leaves it, or unknown where Edit would refuse or match differently', () => {
  const edit = (old_string: string, new_string: string, replace_all?: boolean) => ({ old_string, new_string, replace_all })
  expect(afterEdit('a b a', edit('b', 'c'))).toEqual({ kind: 'known', content: 'a c a' })
  expect(afterEdit('a b a', edit('a', 'x', true))).toEqual({ kind: 'known', content: 'x b x' })
  expect(afterEdit('a b a', edit('a', 'x'))).toEqual({ kind: 'unknown', reason: 'its old_string is in the file more than once' })
  expect(afterEdit('a b', edit('q', 'x'))).toEqual({ kind: 'unknown', reason: 'its old_string is not in the file as written' })
  expect(afterEdit('a b', edit('b', 'b'))).toEqual({ kind: 'unknown', reason: 'its old_string and new_string are the same' })
  expect(afterEdit(null, edit('b', 'c'))).toEqual({ kind: 'unknown', reason: 'the file could not be read' })
  expect(afterEdit(null, edit('', 'new'))).toEqual({ kind: 'known', content: 'new' })
  expect(afterEdit(' \n', edit('', 'new'))).toEqual({ kind: 'known', content: 'new' })
  expect(afterEdit('old', edit('', 'new'))).toEqual({ kind: 'unknown', reason: 'its old_string is empty and the file is not' })
  for (const pattern of ["$&", "$'", '$`', '$$', '$1', '$<n>']) {
    expect(afterEdit('a b', edit('b', pattern))).toEqual({ kind: 'known', content: 'a ' + pattern })
    expect(afterEdit('b b', edit('b', pattern, true))).toEqual({ kind: 'known', content: pattern + ' ' + pattern })
  }
})

test('verdict: only an error the source holds refuses', () => {
  const at = (message: string) => ({ line: 2, column: 4, message })
  const imported = at('failed to import "x.d2": localfile: access denied: local-file access is disabled')
  expect(verdict({ kind: 'checked', errors: [], warnings: [at('w')] })).toEqual({ kind: 'pass' })
  expect(verdict({ kind: 'checked', errors: [at('bad'), imported], warnings: [] })).toEqual({ kind: 'refuse', errors: [at('bad')] })
  expect(verdict({ kind: 'checked', errors: [imported], warnings: [] })).toEqual({ kind: 'unchecked', reason: 'it imports a file, and the check reads no local files' })
  expect(verdict({ kind: 'unavailable', reason: 'r' })).toEqual({ kind: 'unchecked', reason: 'r' })
})

test('widthLine says a drawing fits up to NARROW_COLUMNS and how to narrow it past that', () => {
  expect(NARROW_COLUMNS).toBe(76)
  expect(widthLine(76)).toBe('Text drawing: 76 columns wide, within the 76 a reply column leaves.')
  expect(widthLine(77)).toBe(
    'Too wide: the text drawing is 77 columns wide, over the 76 a reply column leaves, so a terminal that shows no pictures shows the source instead. Lay it out top to bottom with at most three shapes side by side, shorten each label line to about 20 characters, or split the diagram, then check again.',
  )
  expect(report('nomnoml', { kind: 'checked', errors: [], warnings: [] })).toBe('nomnoml: no errors, no warnings.')
})

test('report and refusal list 20 findings, then count the rest', () => {
  const errors = Array.from({ length: 22 }, (_, n) => ({ line: n + 1, column: 1, message: 'm' + n }))
  const text = report('d2', { kind: 'checked', errors, warnings: [{ line: 1, column: 2, message: 'w' }], counts: { shapes: 1, edges: 0 } })
  const lines = text.split('\n')
  expect(lines[0]).toBe('D2: 22 errors, 1 warning.')
  expect(lines[20]).toBe('error at 20:1: m19')
  expect(lines.slice(21)).toEqual(['and 2 more', 'warning at 1:2: w', '1 shape, no edges.'])
  const refused = refusal('nomnoml', 'Edit', '/w/x.nomnoml', errors).split('\n')
  expect(refused.length).toBe(23)
  expect(refused[21]).toBe('and 2 more')
})

test('readInput takes engine and source, ignores the call around them, and names what is wrong', () => {
  expect(readInput({ tool: TOOL, tool_use_id: 't', engine: 'nomnoml', source: '[a]' })).toEqual({ kind: 'input', engine: 'nomnoml', source: '[a]' })
  expect(readInput({ engine: 'D2', source: 1 })).toEqual({
    kind: 'refused',
    reason: 'check_diagram: engine must be "d2" or "nomnoml"; source must be the diagram source as a string',
  })
  // A missing key gets the message a wrong value of it gets, and a call that is no object says what it must be.
  expect(readInput({ source: '[a]' })).toEqual({ kind: 'refused', reason: 'check_diagram: engine must be "d2" or "nomnoml"' })
  expect(readInput({ engine: 'd2' })).toEqual({ kind: 'refused', reason: 'check_diagram: source must be the diagram source as a string' })
  expect(readInput(null)).toEqual({ kind: 'refused', reason: 'check_diagram: the input must be an object with engine and source' })
})
