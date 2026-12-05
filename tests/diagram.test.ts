import type { EngineInterface, ProcessRunInit, ProcessRunResult } from 'claude-code'
import { expect, test } from 'claude-code/testing'
import { check, render, type CheckResult, type Diagnostic, type Engine, type Host, type RenderOptions, type RenderResult, type Target } from '../hooks/core/diagram'

// The kit refuses $.process.run, $.fs.read and $.wasm.compile from a test
// file's own hooks, and has no process mock, so these tests hand check and
// render a fake Host. Compile-time check: the engine's $ is a Host.
function engineIsHost($: EngineInterface): Host {
  return $
}

type Call = { readonly argv: readonly string[]; readonly init: ProcessRunInit | undefined }
type Answer = ProcessRunResult | { readonly reject: unknown }

/** A host whose d2 gives the answers in order and records each call. WebAssembly and files are out of reach in a test file. */
function fake(...answers: Answer[]): { readonly $: Host; readonly calls: readonly Call[] } {
  const calls: Call[] = []
  const $: Host = {
    process: {
      run: async (argv, init) => {
        calls.push({ argv, init })
        const answer = answers.shift()
        if (answer === undefined) throw new Error('the fake d2 has no answer left')
        if ('reject' in answer) throw answer.reject
        return answer
      },
    },
    wasm: {
      compile: async () => {
        throw new Error('WebAssembly does not run in a test file')
      },
    },
    fs: {
      read: async () => {
        throw new Error('a test file reads no files')
      },
      stat: async () => {
        throw new Error('a test file reads no files')
      },
    },
    plugin: { root: '/plugin' },
  }
  return { $, calls }
}

const ran = (stdout: string, exitCode = 0, stderr = ''): ProcessRunResult => ({ exitCode, stdout, stderr, isStdoutTruncated: false, isStderrTruncated: false })

// Real d2 0.10.1 output (docs/spikes.md S13).
const VALIDATE_BROKEN = JSON.stringify({
  format_version: '1.0',
  valid: false,
  error_count: 1,
  warning_count: 1,
  diagnostics: [
    { severity: 'error', file: '-', line: 2, column: 4, end_line: 4, end_column: 1, message: 'maps must be terminated with }' },
    {
      severity: 'warning',
      code: 'overwritten-style',
      file: '-',
      line: 1,
      column: 1,
      end_line: 1,
      end_column: 18,
      message: 'The next assignment at 2:1 replaces red with blue. Remove the earlier assignment.',
    },
  ],
})
const VALIDATE_CLEAN = '{"format_version":"1.0","valid":true,"error_count":0,"warning_count":0,"diagnostics":[]}'
const RENDER_BROKEN =
  'err: failed to compile -: -:1:12: unknown shape "nosuchshape"\n' +
  'err: -:2:15: expected "fill" to be a valid named color ("orange"), a hex code ("#f0ff3a"), or a gradient ("linear-gradient(red, blue)")\n'
// d2's markup: a shape is a <g class="shape">, an edge a path with class "connection stroke-…", its arrowhead "connection fill-…".
const SVG_3_SHAPES_2_EDGES =
  '<svg xmlns="http://www.w3.org/2000/svg"><defs><marker><polygon class="connection fill-B1"/></marker></defs>' +
  '<g class="YQ=="><g class="shape"><rect/></g></g><g class="Yg=="><g class="shape"><rect/></g></g><g class="Yw=="><g class="shape"><rect/></g></g>' +
  '<g class="KGEgLSZndDsgYilbMF0="><path class="connection stroke-B1"/></g><g class="KGIgLSZndDsgYylbMF0="><path class="connection stroke-B1"/></g></svg>'
const ENOENT = 'cc-modpack: $.process.run(d2) failed to start: ENOENT: Executable not found in $PATH: "d2"'

/** The flags every d2 run must carry, and the one it must never carry. */
function expectSafeRuns(calls: readonly Call[], source: string): void {
  for (const { argv, init } of calls) {
    expect(argv[0]).toBe('d2')
    expect(argv).toContain('--allow-local-files=false')
    expect(argv).toContain('--bundle=false')
    expect(argv.some((arg) => arg.startsWith('--allow-private-network'))).toBe(false)
    expect(init?.stdin).toBe(source)
    expect(init?.cwd).toBe('/plugin')
    const timeout = init?.timeoutMs ?? 0
    expect(timeout > 0 && timeout <= 10_000).toBe(true)
  }
}

// nomnoml runs for real.

const NOMNOML = '[user] -> [web]\n[web] -> [api]\n[api] -> [<database> db]\n[api|[cache] -> [store]]\n'

test('nomnoml: check counts every shape and edge, nested compartments included', async () => {
  const { $ } = fake()
  expect(await check($, 'nomnoml', NOMNOML)).toEqual({ kind: 'checked', errors: [], warnings: [], counts: { shapes: 6, edges: 4 } })
})

test("nomnoml: check gives the parser's line and says its column is unreliable", async () => {
  const { $ } = fake()
  const stray = await check($, 'nomnoml', '[A] -> [B]\n[B] -> [C]\n[C]] -> [D]\n')
  if (stray.kind !== 'checked') throw new Error('expected a check, got ' + JSON.stringify(stray))
  expect(stray.errors.length).toBe(1)
  expect(stray.errors[0]?.line).toBe(3)
  expect(stray.errors[0]?.column).toBe(4)
  expect(stray.errors[0]?.message).toContain('unreliable column')
  expect(stray.counts).toBe(undefined)
  // An unclosed bracket: the parser stops at the end of the file, past line 3.
  const unclosed = await check($, 'nomnoml', '[A] -> [B]\n[B] -> [C]\n[C] -> [D\n')
  if (unclosed.kind !== 'checked') throw new Error('expected a check, got ' + JSON.stringify(unclosed))
  expect((unclosed.errors[0]?.line ?? 0) >= 3).toBe(true)
})

test('nomnoml: render draws an SVG in-process, and a broken source is invalid', async () => {
  const { $, calls } = fake()
  const drawn = await render($, 'nomnoml', NOMNOML, 'svg')
  if (drawn.kind !== 'svg') throw new Error('expected an SVG, got ' + JSON.stringify(drawn))
  expect(drawn.svg.startsWith('<svg')).toBe(true)
  for (const label of ['user', 'web', 'api', 'db', 'cache', 'store']) expect(drawn.svg).toContain('>' + label + '<')
  const broken = await render($, 'nomnoml', '[C]] -> [D]', 'svg')
  expect(broken.kind).toBe('invalid')
  expect(calls.length).toBe(0)
})

test("nomnoml: its text drawing is d2's drawing of the D2 that the pack writes from its tree, under the flags of every d2 run", async () => {
  const { $, calls } = fake(ran('┌───┐\n│ a │\n└───┘\n'))
  expect(await render($, 'nomnoml', '[a] -> [<database> b]\n', 'text', { layout: 'elk', theme: 3 })).toEqual({ kind: 'text', text: '┌───┐\n│ a │\n└───┘\n' })
  expect(calls.length).toBe(1)
  expectSafeRuns(calls, 'direction: down\nn1: "a"\nn2: "b" {shape: cylinder}\nn1 -> n2\n')
  expect(calls[0]?.argv.join(' ')).toContain('--layout elk --theme 3 --stdout-format txt')
})

test('nomnoml: a text drawing that d2 cannot make is unavailable, never an error in a source the person did not write, and a broken nomnoml source runs no d2', async () => {
  expect(await render(fake({ reject: new Error(ENOENT) }).$, 'nomnoml', NOMNOML, 'text')).toEqual({
    kind: 'unavailable',
    reason: 'a nomnoml text drawing is made by d2: d2 is not on PATH: install D2 to check and draw D2 diagrams',
  })
  expect(await render(fake(ran('', 1, RENDER_BROKEN)).$, 'nomnoml', NOMNOML, 'text')).toEqual({
    kind: 'unavailable',
    reason: 'd2 could not draw the nomnoml diagram as text: unknown shape "nosuchshape"',
  })
  const { $, calls } = fake()
  expect((await render($, 'nomnoml', '[C]] -> [D]', 'text')).kind).toBe('invalid')
  expect(calls.length).toBe(0)
})

test('nomnoml: 200 shapes and edges draw, 201 do not, and check still counts them', async () => {
  const { $ } = fake()
  const cycle = Array.from({ length: 100 }, (_, n) => `[n${n}] -> [n${(n + 1) % 100}]`).join('\n')
  expect((await render($, 'nomnoml', cycle, 'svg')).kind).toBe('svg')
  const chain = Array.from({ length: 100 }, (_, n) => `[n${n}] -> [n${n + 1}]`).join('\n')
  const refused = await render($, 'nomnoml', chain, 'svg')
  expect(refused).toEqual({ kind: 'unavailable', reason: 'the diagram has 201 shapes and edges; nomnoml draws at most 200' })
  expect(await check($, 'nomnoml', chain)).toEqual({ kind: 'checked', errors: [], warnings: [], counts: { shapes: 101, edges: 100 } })
})

test('a source over 65,536 characters is refused before any engine runs', async () => {
  const { $, calls } = fake()
  const long = 'a -> b\n'.repeat(9_400)
  expect(long.length > 65_536).toBe(true)
  const refused = { kind: 'unavailable', reason: 'the source is over 65,536 characters' }
  for (const engine of ['d2', 'nomnoml'] as const) {
    expect(await check($, engine, long)).toEqual(refused)
    for (const target of ['svg', 'png', 'text'] as const) expect(await render($, engine, long, target)).toEqual(refused)
  }
  expect(calls.length).toBe(0)
})

// D2 through the fake host.

test('d2: check maps validate --json to errors and warnings and skips the count on an error', async () => {
  const source = 'a.style.fill: red\nb: {\n  shape: circle\n'
  const { $, calls } = fake(ran(VALIDATE_BROKEN, 1))
  expect(await check($, 'd2', source)).toEqual({
    kind: 'checked',
    errors: [{ line: 2, column: 4, message: 'maps must be terminated with }' }],
    warnings: [{ line: 1, column: 1, message: 'The next assignment at 2:1 replaces red with blue. Remove the earlier assignment.' }],
  })
  expect(calls.length).toBe(1)
  expect(calls[0]?.argv).toContain('validate')
  expect(calls[0]?.argv).toContain('--json')
  expectSafeRuns(calls, source)
})

test('d2: a clean check counts shapes and edges from one render, and leaves counts out without them', async () => {
  const source = 'a -> b\nb -> c\n'
  const counted = fake(ran(VALIDATE_CLEAN), ran(SVG_3_SHAPES_2_EDGES))
  expect(await check(counted.$, 'd2', source)).toEqual({ kind: 'checked', errors: [], warnings: [], counts: { shapes: 3, edges: 2 } })
  expect(counted.calls.length).toBe(2)
  expect(counted.calls[1]?.argv).toContain('svg')
  expectSafeRuns(counted.calls, source)
  const clean = { kind: 'checked', errors: [], warnings: [] }
  expect(await check(fake(ran(VALIDATE_CLEAN), ran('<svg></svg>')).$, 'd2', source)).toEqual(clean)
  expect(await check(fake(ran(VALIDATE_CLEAN), ran('', 1, RENDER_BROKEN)).$, 'd2', source)).toEqual(clean)
  expect(await check(fake(ran(VALIDATE_CLEAN), { reject: new Error('timed out') }).$, 'd2', source)).toEqual(clean)
  // A cut SVG would undercount, so counts are left out.
  expect(await check(fake(ran(VALIDATE_CLEAN), { ...ran(SVG_3_SHAPES_2_EDGES), isStdoutTruncated: true }).$, 'd2', source)).toEqual(clean)
})

test('d2: a missing d2, a failed run or an unreadable report is unavailable, never a throw', async () => {
  const missing = await check(fake({ reject: new Error(ENOENT) }).$, 'd2', 'a -> b')
  expect(missing).toEqual({ kind: 'unavailable', reason: 'd2 is not on PATH: install D2 to check and draw D2 diagrams' })
  expect(await render(fake({ reject: new Error(ENOENT) }).$, 'd2', 'a -> b', 'svg')).toEqual(missing)
  const late = await check(fake({ reject: new Error('$.process.run(d2) timed out after 5000 ms') }).$, 'd2', 'a -> b')
  expect(late.kind).toBe('unavailable')
  expect(late.kind === 'unavailable' && late.reason.startsWith('d2 did not finish:')).toBe(true)
  for (const reject of ['a string', undefined, null, { odd: true }]) {
    expect((await check(fake({ reject }).$, 'd2', 'a -> b')).kind).toBe('unavailable')
  }
  for (const stdout of ['', 'null', '[]', '{"diagnostics":"x"}', '{"diagnostics":[{"severity":"error"}]}', 'not json']) {
    expect(await check(fake(ran(stdout, 1)).$, 'd2', 'a -> b')).toEqual({ kind: 'unavailable', reason: 'd2 validate gave a report the pack cannot read' })
  }
  expect(await check(fake(ran('', 2, 'err: bad usage')).$, 'd2', 'a -> b')).toEqual({ kind: 'unavailable', reason: 'd2 validate exited 2: err: bad usage' })
})

test('d2: odd positions read as 1-based whole numbers', async () => {
  const report = JSON.stringify({ diagnostics: [{ severity: 'error', line: 0, column: -3, message: 'm' }, { severity: 'note', line: 2.7, message: 'n' }] })
  const raw = report.replace('"line":0', '"line":1e400')
  expect(await check(fake(ran(raw, 1)).$, 'd2', 'x')).toEqual({
    kind: 'checked',
    errors: [{ line: 1, column: 1, message: 'm' }],
    warnings: [{ line: 2, column: 1, message: 'n' }],
  })
})

test('d2: render passes layout and theme, draws SVG and text, and caps the output', async () => {
  const source = 'a -> b'
  const svg = fake(ran('<svg>a b</svg>'))
  expect(await render(svg.$, 'd2', source, 'svg', { layout: 'elk', theme: 200 })).toEqual({ kind: 'svg', svg: '<svg>a b</svg>' })
  const argv = svg.calls[0]?.argv ?? []
  expect(argv.join(' ')).toContain('--layout elk --theme 200 --stdout-format svg - -')
  expectSafeRuns(svg.calls, source)
  const text = fake(ran('┌───┐\n│ a │\n└───┘\n'))
  expect(await render(text.$, 'd2', source, 'text')).toEqual({ kind: 'text', text: '┌───┐\n│ a │\n└───┘\n' })
  expect(text.calls[0]?.argv.join(' ')).toContain('--layout dagre --theme 0 --stdout-format txt - -')
  expect(await render(fake(ran('x'.repeat(131_073))).$, 'd2', source, 'svg')).toEqual({ kind: 'unavailable', reason: 'the SVG is over 131,072 characters' })
  expect(await render(fake(ran('x'.repeat(131_072))).$, 'd2', source, 'text')).toEqual({ kind: 'text', text: 'x'.repeat(131_072) })
  const cut: ProcessRunResult = { ...ran('<svg>'), isStdoutTruncated: true }
  expect(await render(fake(cut).$, 'd2', source, 'svg')).toEqual({ kind: 'unavailable', reason: 'the SVG is over 131,072 characters' })
})

test('d2: a failed render is invalid at its line and column, or unavailable without one', async () => {
  expect(await render(fake(ran('', 1, RENDER_BROKEN)).$, 'd2', 'x', 'svg')).toEqual({
    kind: 'invalid',
    errors: [
      { line: 1, column: 12, message: 'unknown shape "nosuchshape"' },
      { line: 2, column: 15, message: 'expected "fill" to be a valid named color ("orange"), a hex code ("#f0ff3a"), or a gradient ("linear-gradient(red, blue)")' },
    ],
  })
  expect(await render(fake(ran('', 1, 'err: bad usage: --theme could not be found.\n')).$, 'd2', 'x', 'svg')).toEqual({
    kind: 'unavailable',
    reason: 'd2 exited 1: err: bad usage: --theme could not be found.',
  })
  expect(await render(fake(ran('\n')).$, 'd2', 'vars: {}', 'svg')).toEqual({
    kind: 'invalid',
    errors: [{ line: 1, column: 1, message: 'D2 drew nothing: the diagram has no shapes.' }],
  })
})

test('png: without WebAssembly the drawer is unavailable, and d2 never runs for it', async () => {
  const { $, calls } = fake(ran('<svg/>'))
  for (const engine of ['d2', 'nomnoml'] as const) {
    const drawn = await render($, engine, 'a -> b', 'png')
    expect(drawn.kind).toBe('unavailable')
    expect(drawn.kind === 'unavailable' && drawn.reason.startsWith('the PNG drawer did not load:')).toBe(true)
  }
  expect(calls.length).toBe(0)
})

// Property: check and render answer every input, well formed, and never throw.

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

function pick<T>(rand: () => number, items: readonly [T, ...T[]]): T {
  return items[Math.floor(rand() * items.length)] ?? items[0]
}

const TOKENS = [
  '[', ']', '|', ';', '->', '--', '<-', ':>', '+->', 'o->', '-/-', '#zoom: 2', '#fontSize: 1e9', '#direction: right', '<database>', '<frame>',
  '<actor>', '<note>', 'a', 'b', 'Foo', ' ', '\n', '\\', '//', '"', '<', '>', '&', '{', '}', ':', '.', 'é', '한', '😀', 'shape: circle', '...@x',
  'vars: {', 'a.b.c', '*', '\x00', '\r',
] as const

function randomSource(rand: () => number): string {
  let source = ''
  for (let n = Math.floor(rand() * 30); n > 0; n -= 1) source += pick(rand, TOKENS)
  return source
}

const STDOUTS = [
  '', 'null', '[]', '{}', 'not json', '{"diagnostics":"x"}', VALIDATE_CLEAN, VALIDATE_BROKEN, SVG_3_SHAPES_2_EDGES,
  '{"diagnostics":[{"severity":"error","line":1e400,"column":-1,"message":"m"}]}',
  '{"diagnostics":[{"severity":7,"line":1,"column":1,"message":"m"}]}', '<svg></svg>', 'x'.repeat(131_073),
] as const
const STDERRS = ['', RENDER_BROKEN, 'err: -:0:0: zero', 'err: -:99999999999999999999:1: big', 'err: plain', 'warn: -:1:1: only a warning'] as const
const REJECTIONS = [new Error(ENOENT), new Error('timed out'), 'a string', undefined, null, 42, { odd: true }] as const

function randomAnswer(rand: () => number): Answer {
  if (rand() < 0.2) return { reject: pick(rand, REJECTIONS) }
  return {
    exitCode: pick(rand, [0, 0, 1, 2, -1, 255]),
    stdout: pick(rand, STDOUTS),
    stderr: pick(rand, STDERRS),
    isStdoutTruncated: rand() < 0.1,
    isStderrTruncated: rand() < 0.1,
  }
}

function randomOptions(rand: () => number): RenderOptions {
  return { layout: pick(rand, ['dagre', 'elk']), theme: pick(rand, [0, 200, 999, -1, 1.5]), width: pick(rand, [1, 800, 1400, 4096, 1e9, -5, Number.NaN]) }
}

function wellFormedDiagnostics(diagnostics: readonly Diagnostic[]): boolean {
  return diagnostics.every(
    ({ line, column, message }) => Number.isSafeInteger(line) && line >= 1 && Number.isSafeInteger(column) && column >= 1 && typeof message === 'string',
  )
}

function wellFormed(result: CheckResult | RenderResult): boolean {
  switch (result.kind) {
    case 'checked': {
      const counts = result.counts
      const countsOk = counts === undefined || (Number.isSafeInteger(counts.shapes) && counts.shapes >= 0 && Number.isSafeInteger(counts.edges) && counts.edges >= 0)
      return countsOk && wellFormedDiagnostics(result.errors) && wellFormedDiagnostics(result.warnings)
    }
    case 'invalid':
      return result.errors.length > 0 && wellFormedDiagnostics(result.errors)
    case 'unavailable':
      return result.reason.length > 0
    case 'svg':
      return result.svg.length > 0 && result.svg.length <= 131_072
    case 'text':
      return result.text.length > 0 && result.text.length <= 131_072
    case 'png':
      return result.width >= 1 && result.width <= 4_096 && result.height >= 1 && result.height <= 4_096
    default: {
      const unknown: never = result
      return unknown
    }
  }
}

test('property: check and render answer random sources and random d2 output, well formed, and never throw', { timeoutMs: 60_000 }, async () => {
  const seed = 0xd1a62a
  const rand = generator(seed)
  const failures: string[] = []
  for (let index = 0; index < 1_000; index += 1) {
    const engine: Engine = pick(rand, ['d2', 'nomnoml'])
    const target: Target = pick(rand, ['svg', 'png', 'text'])
    const source = randomSource(rand)
    const options = randomOptions(rand)
    const { $, calls } = fake(randomAnswer(rand), randomAnswer(rand), randomAnswer(rand))
    const checked = await check($, engine, source)
    const drawn = await render($, engine, source, target, options)
    if (!wellFormed(checked) || !wellFormed(drawn)) failures.push(`seed ${seed} case ${index}: ${JSON.stringify({ engine, target, source, checked, drawn })}`)
    // nomnoml runs in this process; d2 draws only its text drawing.
    if (engine === 'nomnoml' && calls.length > (target === 'text' ? 1 : 0)) failures.push(`seed ${seed} case ${index}: nomnoml ran d2`)
    for (const { argv } of calls) {
      if (!argv.includes('--allow-local-files=false') || !argv.includes('--bundle=false') || argv.some((arg) => arg.startsWith('--allow-private-network'))) {
        failures.push(`seed ${seed} case ${index}: unsafe d2 run ${argv.join(' ')}`)
      }
    }
  }
  expect(failures).toEqual([])
})
