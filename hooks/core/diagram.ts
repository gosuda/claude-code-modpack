import type { EngineInterface, ProcessRunResult } from 'claude-code'
import { parse, ParseError, renderSvg, type Directive, type Part } from '../vendor/nomnoml/nomnoml.mjs'
import { initWasm, Resvg } from '../vendor/resvg/index.mjs'
import * as v from '../vendor/valibot/index.mjs'
import { findFonts, fontMemory, type FontHost } from './fonts'
import { nomnomlToD2 } from './nomnoml-d2.lib'
import { oneLine } from './receipts'

// Checks and draws D2 and nomnoml diagrams for Diagrams and Diagram check.
// Neither check nor render throws: a checker or drawer that cannot run
// answers `unavailable` with the reason.
//
// The source is written by the model (the plan's Trust boundaries, item 10):
// - D2 runs as the installed d2 CLI, the source on stdin, 5 s at most per run.
//   It reads no local files (no imports, no local images) and fetches no
//   remote image: --bundle=false leaves image links in the SVG, because
//   bundling would fetch any URL the source names and so send text off the
//   machine. It never gets --allow-private-network.
// - nomnoml runs in this process and cannot be stopped once it lays out, so a
//   diagram of more than 200 shapes and edges is not drawn (100 shapes and 200
//   edges take 1.5 s).
// - A source over 65,536 characters is refused, and so is an SVG or text
//   drawing over 131,072 characters (the Svg element's limit).
// - A PNG is at most 4096 px a side and 2 MiB (the Image element's limits).
// - A PNG's labels in a script the bundled Noto Sans lacks are drawn with a
//   font of the system's or the bundled Noto Sans KR (fonts.ts). Only the
//   code points of the drawing's characters reach fontconfig.

declare global {
  // Both are in the hook environment (docs/spikes.md S12); the es2023 lib lacks them.
  interface Uint8ArrayConstructor {
    fromBase64(base64: string): Uint8Array
  }
  interface Uint8Array<TArrayBuffer extends ArrayBufferLike = ArrayBufferLike> {
    toBase64(): string
  }
}

/** The parts of `$` this module uses. The engine's `$` is one. */
export type Host = {
  readonly process: Pick<EngineInterface['process'], 'run'>
  readonly wasm: Pick<EngineInterface['wasm'], 'compile'>
  readonly fs: FontHost['fs']
  readonly plugin: Pick<EngineInterface['plugin'], 'root'>
}

export type Engine = 'd2' | 'nomnoml'

/** svg: the SVG document. png: a picture drawn from it with the bundled Noto Sans and, for other scripts, the fonts of fonts.ts. text: d2's text drawing, of the D2 source or of the D2 that the pack writes from a nomnoml tree. */
export type Target = 'svg' | 'png' | 'text'

/** A finding at a 1-based line and column of the source. */
export type Diagnostic = { readonly line: number; readonly column: number; readonly message: string }

/**
 * Shapes and edges. A container counts as a shape. For D2 they are read off a
 * render, so a sequence diagram's lifelines count as edges.
 */
export type Counts = { readonly shapes: number; readonly edges: number }

export type Unavailable = { readonly kind: 'unavailable'; readonly reason: string }

/** counts is left out where the engine gave no source for it. */
export type CheckResult =
  | { readonly kind: 'checked'; readonly errors: readonly Diagnostic[]; readonly warnings: readonly Diagnostic[]; readonly counts?: Counts }
  | Unavailable

/** png is base64. invalid: the source has errors; unavailable: the drawer could not draw it. */
export type RenderResult =
  | { readonly kind: 'svg'; readonly svg: string }
  | { readonly kind: 'png'; readonly png: string; readonly width: number; readonly height: number }
  | { readonly kind: 'text'; readonly text: string }
  | { readonly kind: 'invalid'; readonly errors: readonly Diagnostic[] }
  | Unavailable

/** layout and theme apply to D2 (dagre and theme 0 when left out); width is the PNG's in pixels (1400 when left out). */
export type RenderOptions = { readonly layout?: 'dagre' | 'elk'; readonly theme?: number; readonly width?: number }

type D2Style = { readonly layout: 'dagre' | 'elk'; readonly theme: number }

const MAX_SOURCE = 65_536
const MAX_DRAWING = 131_072
const D2_TIMEOUT_MS = 5_000
const NOMNOML_MAX_PARTS = 200
const PNG_WIDTH = 1_400
const PNG_MAX_SIDE = 4_096
const PNG_MAX_BYTES = 2 * 1024 * 1024
const PNG_CACHE = 16

// On every d2 run. A flag overrides its D2_* variable in the environment.
// --target= draws the root board alone, since d2 writes no layers or steps to stdout.
const D2 = ['d2', '--allow-local-files=false', '--bundle=false', '--watch=false', '--no-xml-tag', '--target='] as const

/**
 * Checks a diagram source: errors and warnings at line and column, and counts
 * where the engine gives them. D2 runs `d2 validate --json` and, when it finds
 * no error, one render to count from. With local files off, validate reports
 * an import as an error. nomnoml runs its parser, which gives the line where
 * it stopped and an unreliable column; the message says so.
 */
export async function check($: Host, engine: Engine, source: string): Promise<CheckResult> {
  try {
    if (source.length > MAX_SOURCE) return unavailable('the source is over 65,536 characters')
    switch (engine) {
      case 'd2':
        return await checkD2($, source)
      case 'nomnoml':
        return checkNomnoml(source)
      default: {
        const unknown: never = engine
        return unavailable(`no engine named ${String(unknown)}`)
      }
    }
  } catch (error) {
    return unavailable(`the check failed: ${oneLine(error)}`)
  }
}

/**
 * Draws a diagram source as an SVG, a PNG or a text drawing. A PNG is drawn
 * from the SVG by resvg, compiled once per load, with the bundled Noto Sans,
 * and the last 16 PNGs are kept for a redraw.
 */
export async function render($: Host, engine: Engine, source: string, target: Target, options: RenderOptions = {}): Promise<RenderResult> {
  try {
    if (source.length > MAX_SOURCE) return unavailable('the source is over 65,536 characters')
    const style: D2Style = { layout: options.layout ?? 'dagre', theme: options.theme ?? 0 }
    switch (target) {
      case 'svg':
        return await drawSvg($, engine, source, style)
      case 'text':
        return engine === 'd2' ? await drawD2($, source, style, 'txt') : await drawNomnomlText($, source, style)
      case 'png':
        return await drawPng($, engine, source, style, pngWidth(options.width))
      default: {
        const unknown: never = target
        return unavailable(`no target named ${String(unknown)}`)
      }
    }
  } catch (error) {
    return unavailable(`the drawing failed: ${oneLine(error)}`)
  }
}

function unavailable(reason: string): Unavailable {
  return { kind: 'unavailable', reason }
}

/** A 1-based position from an engine's number; 1 for anything else. */
function position(value: number): number {
  const whole = Math.floor(value)
  return Number.isSafeInteger(whole) && whole >= 1 ? whole : 1
}

// D2

type Ran = { readonly kind: 'ran'; readonly result: ProcessRunResult } | Unavailable

async function runD2($: Host, args: readonly string[], source: string): Promise<Ran> {
  try {
    const result = await $.process.run([...D2, ...args], { stdin: source, cwd: $.plugin.root, timeoutMs: D2_TIMEOUT_MS })
    return { kind: 'ran', result }
  } catch (error) {
    const text = oneLine(error)
    return unavailable(text.includes('ENOENT') ? 'd2 is not on PATH: install D2 to check and draw D2 diagrams' : `d2 did not finish: ${text}`)
  }
}

// d2 validate --json (docs/spikes.md S13); the fields the pack reads.
const Report = v.object({
  diagnostics: v.array(
    v.object({
      severity: v.string(),
      line: v.optional(v.number(), 1),
      column: v.optional(v.number(), 1),
      message: v.string(),
    }),
  ),
})

async function checkD2($: Host, source: string): Promise<CheckResult> {
  const ran = await runD2($, ['validate', '--json', '--warn', 'overwritten-style', '--warn', 'unmatched-glob', '-'], source)
  if (ran.kind === 'unavailable') return ran
  const { exitCode, stdout, stderr } = ran.result
  if (exitCode !== 0 && exitCode !== 1) return unavailable(`d2 validate exited ${exitCode}: ${firstLine(stderr)}`)
  const report = v.safeParse(Report, parseJson(stdout))
  if (!report.success) return unavailable('d2 validate gave a report the pack cannot read')
  const errors: Diagnostic[] = []
  const warnings: Diagnostic[] = []
  for (const { severity, line, column, message } of report.output.diagnostics) {
    ;(severity === 'error' ? errors : warnings).push({ line: position(line), column: position(column), message: oneLine(message) })
  }
  const counts = errors.length === 0 ? await countD2($, source) : undefined
  return counts === undefined ? { kind: 'checked', errors, warnings } : { kind: 'checked', errors, warnings, counts }
}

function parseJson(text: string): unknown {
  try {
    return JSON.parse(text)
  } catch {
    return undefined
  }
}

async function countD2($: Host, source: string): Promise<Counts | undefined> {
  const ran = await runD2($, ['--stdout-format', 'svg', '-', '-'], source)
  if (ran.kind === 'unavailable' || ran.result.exitCode !== 0 || ran.result.isStdoutTruncated) return undefined
  const shapes = ran.result.stdout.match(/<g class="shape"/g)?.length ?? 0
  if (shapes === 0) return undefined
  return { shapes, edges: ran.result.stdout.match(/class="connection stroke-/g)?.length ?? 0 }
}

async function drawD2($: Host, source: string, style: D2Style, format: 'svg' | 'txt'): Promise<RenderResult> {
  const ran = await runD2($, ['--layout', style.layout, '--theme', String(style.theme), '--stdout-format', format, '-', '-'], source)
  if (ran.kind === 'unavailable') return ran
  const { exitCode, stdout, stderr, isStdoutTruncated } = ran.result
  if (exitCode !== 0) {
    const errors = renderErrors(stderr)
    return errors.length > 0 ? { kind: 'invalid', errors } : unavailable(`d2 exited ${exitCode}: ${firstLine(stderr)}`)
  }
  if (stdout.trim() === '') return { kind: 'invalid', errors: [{ line: 1, column: 1, message: 'D2 drew nothing: the diagram has no shapes.' }] }
  if (isStdoutTruncated || stdout.length > MAX_DRAWING) {
    return unavailable(`the ${format === 'svg' ? 'SVG' : 'text drawing'} is over 131,072 characters`)
  }
  return format === 'svg' ? { kind: 'svg', svg: stdout } : { kind: 'text', text: stdout }
}

// A failed render's stderr: "err: failed to compile -: -:2:4: maps must be terminated with }".
const RENDER_ERROR = /-:(\d+):(\d+): (.+)$/

function renderErrors(stderr: string): readonly Diagnostic[] {
  const errors: Diagnostic[] = []
  for (const line of stderr.split('\n')) {
    const found = line.startsWith('err: ') ? RENDER_ERROR.exec(line) : null
    if (found !== null) errors.push({ line: position(Number(found[1])), column: position(Number(found[2])), message: oneLine(found[3] ?? '') })
  }
  return errors
}

function firstLine(text: string): string {
  return oneLine(text.split('\n').find((line) => line.trim() !== '') ?? 'no output')
}

// nomnoml

type Parsed =
  | { readonly kind: 'parsed'; readonly root: Part; readonly directives: readonly Directive[] }
  | { readonly kind: 'invalid'; readonly errors: readonly Diagnostic[] }
  | Unavailable

function parseNomnoml(source: string): Parsed {
  try {
    const { root, directives } = parse(source)
    return { kind: 'parsed', root, directives }
  } catch (error) {
    if (!(error instanceof ParseError)) return unavailable(`nomnoml failed: ${oneLine(error)}`)
    // The column looks 0-based where it can be read at all (docs/spikes.md S11).
    const message = `${oneLine(error)} (nomnoml gives the line where its parser stopped, which can be past the mistake, and an unreliable column)`
    return { kind: 'invalid', errors: [{ line: position(error.line), column: position(error.column + 1), message }] }
  }
}

function checkNomnoml(source: string): CheckResult {
  const parsed = parseNomnoml(source)
  switch (parsed.kind) {
    case 'parsed':
      return { kind: 'checked', errors: [], warnings: [], counts: countParts(parsed.root) }
    case 'invalid':
      return { kind: 'checked', errors: parsed.errors, warnings: [] }
    case 'unavailable':
      return parsed
    default: {
      const unknown: never = parsed
      return unknown
    }
  }
}

function countParts(part: Part): Counts {
  let shapes = part.nodes.length
  let edges = part.assocs.length
  for (const node of part.nodes) {
    for (const inner of node.parts) {
      const counts = countParts(inner)
      shapes += counts.shapes
      edges += counts.edges
    }
  }
  return { shapes, edges }
}

function drawNomnoml(source: string): RenderResult {
  const parsed = parseNomnoml(source)
  if (parsed.kind !== 'parsed') return parsed
  const { shapes, edges } = countParts(parsed.root)
  if (shapes + edges > NOMNOML_MAX_PARTS) {
    return unavailable(`the diagram has ${shapes + edges} shapes and edges; nomnoml draws at most 200`)
  }
  const svg = renderSvg(source)
  return svg.length > MAX_DRAWING ? unavailable('the SVG is over 131,072 characters') : { kind: 'svg', svg }
}

/**
 * nomnoml has no text drawing of its own, so the pack writes its tree as D2
 * and d2 draws that (nomnoml-d2.lib.ts). A mistake in the nomnoml source is
 * invalid, with nomnoml's own finding. Whatever d2 says of the D2 is about
 * the pack's writing, at lines the person never saw, so it is unavailable.
 */
async function drawNomnomlText($: Host, source: string, style: D2Style): Promise<RenderResult> {
  const parsed = parseNomnoml(source)
  if (parsed.kind !== 'parsed') return parsed
  const drawn = await drawD2($, nomnomlToD2(parsed.root, parsed.directives), style, 'txt')
  switch (drawn.kind) {
    case 'invalid':
      return unavailable('d2 could not draw the nomnoml diagram as text: ' + (drawn.errors[0]?.message ?? 'it gave no reason'))
    case 'unavailable':
      return unavailable('a nomnoml text drawing is made by d2: ' + drawn.reason)
    default:
      return drawn
  }
}

async function drawSvg($: Host, engine: Engine, source: string, style: D2Style): Promise<RenderResult> {
  switch (engine) {
    case 'd2':
      return await drawD2($, source, style, 'svg')
    case 'nomnoml':
      return drawNomnoml(source)
    default: {
      const unknown: never = engine
      return unavailable(`no engine named ${String(unknown)}`)
    }
  }
}

// PNG

type Rasterizer = { readonly kind: 'ready'; readonly font: Uint8Array } | Unavailable

// One per load: initWasm takes one module for the life of the glue.
let rasterizer: Promise<Rasterizer> | undefined
// The drawn PNGs, oldest first.
const pngs = new Map<string, RenderResult>()
// What the load remembers of the fonts for the scripts the bundled one lacks.
const fontsFound = fontMemory()

function loadRasterizer($: Host): Promise<Rasterizer> {
  rasterizer ??= (async (): Promise<Rasterizer> => {
    try {
      await initWasm(await $.wasm.compile('../vendor/resvg/index_bg.wasm'))
      const { base64 } = await $.fs.read(`${$.plugin.root}/hooks/vendor/font/NotoSans-Regular.ttf`, { as: 'bytes' })
      return { kind: 'ready', font: Uint8Array.fromBase64(base64) }
    } catch (error) {
      return unavailable(`the PNG drawer did not load: ${oneLine(error)}`)
    }
  })()
  return rasterizer
}

function pngWidth(width: number | undefined): number {
  return width !== undefined && Number.isFinite(width) ? Math.min(PNG_MAX_SIDE, Math.max(1, Math.round(width))) : PNG_WIDTH
}

async function drawPng($: Host, engine: Engine, source: string, style: D2Style, width: number): Promise<RenderResult> {
  const key = JSON.stringify([engine, style.layout, style.theme, width, source])
  const kept = pngs.get(key)
  if (kept !== undefined) {
    pngs.delete(key)
    pngs.set(key, kept)
    return kept
  }
  const ready = await loadRasterizer($)
  if (ready.kind === 'unavailable') return ready
  const vector = await drawSvg($, engine, source, style)
  if (vector.kind !== 'svg') return vector
  const fonts = [ready.font, ...(await findFonts($, fontsFound, vector.svg))]
  let drawn: RenderResult
  try {
    drawn = rasterize(vector.svg, fonts, width)
  } catch (error) {
    // Past a fault inside the module its state is unknown, and initWasm runs once per load.
    rasterizer = Promise.resolve(unavailable('the PNG drawer stopped after a fault; it comes back when the pack reloads'))
    return unavailable(`resvg failed: ${oneLine(error)}`)
  }
  if (drawn.kind === 'png') {
    pngs.set(key, drawn)
    const oldest = pngs.keys().next()
    if (pngs.size > PNG_CACHE && oldest.done !== true) pngs.delete(oldest.value)
  }
  return drawn
}

/**
 * Draws the SVG at `width` pixels wide, or narrower to stay 4096 px tall.
 * A refusal by resvg's parser is unavailable; any other throw is a fault.
 */
function rasterize(svg: string, fonts: readonly Uint8Array[], width: number): RenderResult {
  const size = readSize(svg)
  if (size.kind === 'unavailable') return size
  const { w, h } = size
  const tall = (width * h) / w > PNG_MAX_SIDE
  const fitTo = tall ? { mode: 'height', value: PNG_MAX_SIDE } as const : { mode: 'width', value: width } as const
  if ((tall ? (PNG_MAX_SIDE * w) / h : (width * h) / w) < 1) return unavailable('the drawing is too thin to draw as a picture')
  let resvg: InstanceType<typeof Resvg>
  try {
    resvg = new Resvg(svg, { font: { fontBuffers: [...fonts], defaultFontFamily: 'Noto Sans', sansSerifFamily: 'Noto Sans' }, fitTo, background: 'white' })
  } catch (error) {
    return unavailable(`resvg could not read the SVG: ${oneLine(error)}`)
  }
  try {
    const image = resvg.render()
    try {
      const png = image.asPng()
      if (png.length > PNG_MAX_BYTES) return unavailable('the PNG is over 2 MiB')
      return { kind: 'png', png: png.toBase64(), width: image.width, height: image.height }
    } finally {
      image.free()
    }
  } finally {
    resvg.free()
  }
}

/** The SVG's own size, read without fonts. */
function readSize(svg: string): { readonly kind: 'size'; readonly w: number; readonly h: number } | Unavailable {
  let probe: InstanceType<typeof Resvg>
  try {
    probe = new Resvg(svg)
  } catch (error) {
    return unavailable(`resvg could not read the SVG: ${oneLine(error)}`)
  }
  try {
    const w = probe.width
    const h = probe.height
    return w > 0 && h > 0 && Number.isFinite(w) && Number.isFinite(h) ? { kind: 'size', w, h } : unavailable('the SVG has no size')
  } finally {
    probe.free()
  }
}
