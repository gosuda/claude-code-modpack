import type { ConfigPath } from '../core/config'
import * as v from '../vendor/valibot/index.mjs'

// Pure logic for Diagrams: the fence scanner the render hooks, the Mermaid
// guard and the redraw request share, the quotes the redraw request skips,
// the picture box, the steer text, path joins for the exempt paths, and the
// drawing cache. Nothing here calls $.

export type DrawnEngine = 'd2' | 'nomnoml'

/**
 * One fenced code block, as CommonMark reads it closely enough for these
 * uses: up to any prefix of spaces, `>` quote marks and one list marker, then
 * three or more backticks or tildes. A backtick fence's info string holds no
 * backtick. The block ends at a line of the same character, at least as
 * long, or at the end of the text.
 */
export type Fence = {
  /** The first word of the info string, lower-cased, as the engine's CodeBlock reads it; '' for a bare fence. */
  readonly language: string
  /** The opening line's offset in the text. */
  readonly start: number
  /** Past the closing line and its newline, or the text's length when the fence never closes. */
  readonly end: number
  /** What stands before the fence characters on the opening line. */
  readonly prefix: string
  /** The lines between the fence lines, without the last newline; a top-level fence's indent taken off each. */
  readonly source: string
  readonly isClosed: boolean
  /** Only up to three spaces before the fence: a block of the reply itself, not of a quote or a list. */
  readonly isTopLevel: boolean
}

const OPENING = /^([ \t>]*(?:(?:[-*+]|\d{1,9}[.)])[ \t]+)?)(`{3,}|~{3,})(.*)$/
const CLOSING = /^[ \t>]*(`{3,}|~{3,})[ \t]*$/

/** Every fence in the text, in order. A fence inside another is its content, not a fence. */
export function scanFences(text: string): readonly Fence[] {
  const fences: Fence[] = []
  const lines = splitLines(text)
  let index = 0
  while (index < lines.length) {
    const opening = lines[index]
    const found = opening === undefined ? null : OPENING.exec(opening.body)
    const prefix = found?.[1]
    const marks = found?.[2]
    const info = found?.[3]
    if (opening === undefined || prefix === undefined || marks === undefined || info === undefined || (marks.startsWith('`') && info.includes('`'))) {
      index += 1
      continue
    }
    const isTopLevel = /^ {0,3}$/.test(prefix)
    const body: string[] = []
    let close = index + 1
    let isClosed = false
    for (; close < lines.length; close += 1) {
      const line = lines[close]
      if (line === undefined || !continues(line.body, prefix, isTopLevel)) break
      const closing = CLOSING.exec(line.body)?.[1]
      if (closing !== undefined && closing[0] === marks[0] && closing.length >= marks.length) {
        isClosed = true
        break
      }
      body.push(isTopLevel ? line.body.replace(new RegExp('^ {0,' + prefix.length + '}'), '') : line.body)
    }
    // Unclosed, the fence ends where its quote or list does, or with the text.
    const last = isClosed ? lines[close] : lines[close - 1]
    fences.push({
      language: (info.trim().split(/\s+/)[0] ?? '').toLowerCase(),
      start: opening.start,
      end: last === undefined ? text.length : last.end,
      prefix,
      source: body.join('\n'),
      isClosed,
      isTopLevel,
    })
    index = isClosed ? close + 1 : close
  }
  return fences
}

/** Whether a line stays inside a fence opened after `prefix`: any line for a fence of the text itself, a quoted line inside a quote, a blank or indented line inside a list. */
function continues(line: string, prefix: string, isTopLevel: boolean): boolean {
  if (isTopLevel) return true
  if (prefix.includes('>')) return /^[ \t]*>/.test(line)
  return line.trim() === '' || line.length - line.trimStart().length >= prefix.length
}

type Line = { readonly start: number; readonly end: number; readonly body: string }

/** The text's lines: `end` is past the newline, and `body` holds no newline or carriage return. */
function splitLines(text: string): readonly Line[] {
  const lines: Line[] = []
  let start = 0
  while (start < text.length) {
    const newline = text.indexOf('\n', start)
    const end = newline < 0 ? text.length : newline + 1
    lines.push({ start, end, body: text.slice(start, newline < 0 ? text.length : newline).replace(/\r$/, '') })
    start = end
  }
  return lines
}

/** How many Mermaid fences the text holds, at any depth, closed or not. */
export function countMermaid(text: string): number {
  return scanFences(text).filter((fence) => fence.language === 'mermaid').length
}

/** Whether going from `before` to `after` adds a Mermaid fence: the after side holds more of them. */
export function addsMermaid(before: string, after: string): boolean {
  return countMermaid(after) > countMermaid(before)
}

// Quotes: a reply that shows an existing Mermaid source asks no redraw.

/** The most characters of Mermaid source one turn keeps for telling a quote from a new diagram. */
export const READ_KEPT = 262_144

// A Read record that holds text; any other (an image, a PDF, a hook's own answer) brings no source.
const ReadText = v.object({ type: v.literal('text'), file: v.object({ content: v.string() }) })

/**
 * The Mermaid source a Read of `path` brought in: a Mermaid file's text, or
 * the bodies of a Markdown file's Mermaid fences, parted by a NUL; '' for any
 * other file or record. Line ends read as the fence scanner reads them. The
 * record holds the file's own text; the model reads it with line numbers
 * (seen live on Claude Code 2.1.337), which a faithful quote leaves out.
 */
export function mermaidRead(path: string, record: unknown): string {
  const read = v.safeParse(ReadText, record)
  if (!read.success) return ''
  const text = read.output.file.content.replaceAll('\r\n', '\n')
  if (isMermaidFile(path)) return text
  if (!isMarkdownFile(path)) return ''
  return scanFences(text)
    .filter((fence) => fence.language === 'mermaid')
    .map((fence) => fence.source)
    .join('\0')
}

/**
 * `kept` with `source` after it, parted by a NUL so no body matches across
 * two reads, cut to the newest READ_KEPT characters. `isCut` says the cut
 * dropped text.
 */
export function keepRead(kept: string, source: string): { readonly text: string; readonly isCut: boolean } {
  if (source === '') return { text: kept, isCut: false }
  const joined = kept === '' ? source : kept + '\0' + source
  return joined.length > READ_KEPT ? { text: joined.slice(joined.length - READ_KEPT), isCut: true } : { text: joined, isCut: false }
}

/**
 * Whether `answer` holds a Mermaid fence that is not a quote: its body,
 * trimmed, is empty or does not occur in `read`, the sources read this turn.
 */
export function hasUnquotedMermaid(answer: string, read: string): boolean {
  return scanFences(answer).some((fence) => {
    const body = fence.source.trim()
    return fence.language === 'mermaid' && (body === '' || !read.includes(body))
  })
}

/** The file after an Edit, or null when `oldString` is empty or not in it (the tool then fails, or makes a new file). */
export function editedText(file: string, oldString: string, newString: string, replaceAll: boolean): string | null {
  if (oldString === '') return null
  const at = file.indexOf(oldString)
  if (at < 0) return null
  return replaceAll ? file.split(oldString).join(newString) : file.slice(0, at) + newString + file.slice(at + oldString.length)
}

/** Each Mermaid fence replaced by one line, `notice` after the fence's own prefix, so a list or quote stays one. */
export function withoutMermaid(text: string, notice: string): string {
  const fences = scanFences(text).filter((fence) => fence.language === 'mermaid')
  if (fences.length === 0) return text
  let out = ''
  let at = 0
  for (const fence of fences) {
    out += text.slice(at, fence.start) + fence.prefix + notice + (text.slice(fence.start, fence.end).endsWith('\n') ? '\n' : '')
    at = fence.end
  }
  return out + text.slice(at)
}

export type Segment =
  | { readonly kind: 'text'; readonly text: string }
  | { readonly kind: 'diagram'; readonly engine: DrawnEngine; readonly source: string; readonly text: string }

/**
 * The reply cut at each closed top-level d2 or nomnoml fence. Each segment's
 * `text` is its part of the reply as written, so the texts joined are the reply.
 */
export function splitReply(text: string): readonly Segment[] {
  const segments: Segment[] = []
  let at = 0
  for (const fence of scanFences(text)) {
    const engine = drawnEngine(fence.language)
    if (engine === null || !fence.isClosed || !fence.isTopLevel) continue
    if (fence.start > at) segments.push({ kind: 'text', text: text.slice(at, fence.start) })
    segments.push({ kind: 'diagram', engine, source: fence.source, text: text.slice(fence.start, fence.end) })
    at = fence.end
  }
  if (at < text.length) segments.push({ kind: 'text', text: text.slice(at) })
  return segments
}

export function drawnEngine(language: string): DrawnEngine | null {
  return language === 'd2' || language === 'nomnoml' ? language : null
}

// Files

/** A Mermaid file by its name: .mmd or .mermaid, in any case. */
export function isMermaidFile(path: string): boolean {
  return /\.(?:mmd|mermaid)$/i.test(path)
}

/** A file that viewers draw as Markdown, fences included. */
export function isMarkdownFile(path: string): boolean {
  return /\.(?:md|markdown|mdx)$/i.test(path)
}

/** `path` against `cwd` when it is relative. */
export function absolute(path: string, cwd: string): string {
  return path.startsWith('/') ? path : cwd.replace(/\/+$/, '') + '/' + path
}

/** An exempt path's absolute spelling, or null for one under ~/ while HOME is unknown. */
export function exemptRoot(path: ConfigPath, home: string | undefined, cwd: string): string | null {
  switch (path.root) {
    case 'absolute':
      return '/' + path.path
    case 'home':
      return home === undefined || !home.startsWith('/') ? null : home.replace(/\/+$/, '') + '/' + path.path
    case 'project':
      return cwd.replace(/\/+$/, '') + '/' + path.path
    default: {
      const unknown: never = path.root
      return unknown
    }
  }
}

/** `tail` joined onto the absolute `base` by spelling: "." dropped, ".." taking off one segment, never above the root. */
export function lexicalJoin(base: string, tail: readonly string[]): string {
  const segments = base.split('/').filter((segment) => segment !== '')
  for (const segment of tail) {
    if (segment === '' || segment === '.') continue
    if (segment === '..') segments.pop()
    else segments.push(segment)
  }
  return '/' + segments.join('/')
}

/** Whether the absolute `path` is `root` or lies under it. */
export function isInside(path: string, root: string): boolean {
  const base = root.replace(/\/+$/, '')
  return path === base || base === '' || path.startsWith(base + '/')
}

// The picture box

export type Viewport = { readonly columns: number; readonly rows: number }
export type Box = { readonly columns: number; readonly rows: number }
export type Size = { readonly width: number; readonly height: number }

/** Where no surface has measured. */
export const DEFAULT_VIEWPORT: Viewport = { columns: 80, rows: 24 }
/**
 * A cell's width in pixels: a picture takes a column for each CELL_PX of its
 * own width, and its PNG is drawn CELL_PX wide per column. Raster time grows
 * with the pixels, and it runs in the hooks' thread.
 */
export const CELL_PX = 10
const MIN_COLUMNS = 12
// A cell is about twice as tall as it is wide.
const CELL_ASPECT = 2

function clamp(value: number, low: number, high: number): number {
  return Math.min(high, Math.max(low, value))
}

function room(viewport: Viewport): Box {
  // The reply's bullet and indent take columns, and the prompt takes rows.
  return { columns: clamp(Math.floor(viewport.columns) - 4, 1, 255), rows: clamp(Math.floor(viewport.rows) - 4, 4, 255) }
}

/** The SVG's own size: its root's viewBox, else its width and height in pixels. Null when it states neither. */
export function svgSize(svg: string): Size | null {
  const root = /<svg\b[^>]*>/i.exec(svg)?.[0]
  if (root === undefined) return null
  const box = /\sviewBox\s*=\s*["']([^"']*)["']/i.exec(root)?.[1]
  const parts = box?.trim().split(/[\s,]+/).map(Number) ?? []
  const fromBox = parts.length === 4 ? { width: parts[2] ?? 0, height: parts[3] ?? 0 } : null
  const attribute = (name: string): number => Number(new RegExp('\\s' + name + '\\s*=\\s*["\']([\\d.]+)(?:px)?["\']', 'i').exec(root)?.[1] ?? NaN)
  const size = fromBox ?? { width: attribute('width'), height: attribute('height') }
  return Number.isFinite(size.width) && Number.isFinite(size.height) && size.width > 0 && size.height > 0 ? size : null
}

/** The columns a picture takes: as many as its own width needs at CELL_PX, at least 12, within the viewport, and fewer where its height would pass the viewport's. */
export function pictureColumns(size: Size | null, viewport: Viewport): number {
  const { columns } = room(viewport)
  if (size === null) return columns
  const wanted = clamp(Math.ceil(size.width / CELL_PX), Math.min(MIN_COLUMNS, columns), columns)
  return pictureBox(size, wanted, viewport).columns
}

// D2's text drawing

/**
 * Whether a terminal draws the character two cells wide: Unicode's East Asian
 * Wide and Fullwidth ranges (Hangul, kana, CJK ideographs, fullwidth forms)
 * and the main emoji blocks. A character of ambiguous width counts as narrow,
 * as terminals draw it unless they are set otherwise.
 */
export function isWide(char: string): boolean {
  const code = char.codePointAt(0) ?? 0
  return (
    code >= 0x1100 &&
    (code <= 0x115f ||
      code === 0x2329 ||
      code === 0x232a ||
      (code >= 0x2e80 && code <= 0xa4cf && code !== 0x303f) ||
      (code >= 0xac00 && code <= 0xd7a3) ||
      (code >= 0xf900 && code <= 0xfaff) ||
      (code >= 0xfe10 && code <= 0xfe19) ||
      (code >= 0xfe30 && code <= 0xfe6f) ||
      (code >= 0xff00 && code <= 0xff60) ||
      (code >= 0xffe0 && code <= 0xffe6) ||
      (code >= 0x1f300 && code <= 0x1f64f) ||
      (code >= 0x1f900 && code <= 0x1f9ff) ||
      (code >= 0x20000 && code <= 0x3fffd))
  )
}

/** The cells a line takes in a terminal: two for each wide character, one for any other. */
export function cells(line: string): number {
  let count = 0
  for (const char of line) count += isWide(char) ? 2 : 1
  return count
}

// Padding a row can lose: a space, or a cell of a horizontal edge.
const isFill = (char: string | undefined): boolean => char === ' ' || char === '─'

/** A box-drawing character or an arrowhead: part of a shape or an edge, never of a label. */
function isFrame(char: string): boolean {
  const code = char.codePointAt(0) ?? 0
  return (code >= 0x2500 && code <= 0x257f) || code === 0x25b2 || code === 0x25b6 || code === 0x25bc || code === 0x25c0
}

const isLabel = (char: string | undefined): boolean => char !== undefined && char !== ' ' && !isFrame(char)

/**
 * D2's text drawing with its wide labels back on the grid. d2 0.10.1 gives
 * every character one cell, but a terminal gives a wide one two, so each wide
 * character pushes the rest of its row one cell to the right and the boxes
 * around Korean labels lose their right edge. D2 sizes a box by the label's
 * width in pixels, so the row has padding to give: for each label, as many
 * cells of padding go as the label has wide characters. Half go before it and
 * the rest after it, which keeps it centred; what the padding next to it
 * cannot give goes from the padding further right, before the next label. A
 * row with too little padding stays as near the grid as it can, and two
 * labels keep a cell between them.
 */
export function alignWide(text: string): string {
  return text.split('\n').map(alignRow).join('\n')
}

function alignRow(row: string): string {
  const chars = [...row]
  if (!chars.some((char) => isWide(char))) return row
  const gone = new Set<number>()
  let at = 0
  while (at < chars.length) {
    if (!isLabel(chars[at])) {
      at += 1
      continue
    }
    // A label runs through single spaces: "API 서버" is one label.
    let end = at + 1
    while (isLabel(chars[end]) || (chars[end] === ' ' && isLabel(chars[end + 1]))) end += 1
    const wide = chars.slice(at, end).filter((char) => isWide(char)).length
    if (wide > 0) {
      // One cell of padding stays between two labels, so they do not run together.
      const before: number[] = []
      let left = at - 1
      for (; left >= 0 && isFill(chars[left]) && !gone.has(left); left -= 1) before.push(left)
      while (gone.has(left)) left -= 1
      if (isLabel(chars[left])) before.pop()
      const after: number[] = []
      let right = end
      for (; isFill(chars[right]); right += 1) after.push(right)
      if (isLabel(chars[right])) after.pop()
      const beyond: number[] = []
      for (; right < chars.length && !isLabel(chars[right]); right += 1) if (isFill(chars[right])) beyond.push(right)
      if (beyond.at(-1) === right - 1 && isLabel(chars[right])) beyond.pop()
      const fromAfter = Math.min(wide - Math.min(Math.floor(wide / 2), before.length), after.length)
      const fromBefore = Math.min(wide - fromAfter, before.length)
      for (const index of [...before.slice(0, fromBefore), ...after.slice(0, fromAfter), ...beyond.slice(0, wide - fromBefore - fromAfter)]) gone.add(index)
    }
    at = end
  }
  return chars.filter((_, index) => !gone.has(index)).join('')
}

/** The cells the widest line of a text drawing takes. */
export function textWidth(text: string): number {
  return Math.max(0, ...text.split('\n').map(cells))
}

/** Whether every line of a text drawing fits the viewport, counted in cells, so it can stand for the picture without wrapping. */
export function fitsWidth(text: string, viewport: Viewport): boolean {
  return textWidth(text) <= room(viewport).columns
}

/** The columns a text drawing may take where no surface has measured: what room() leaves of DEFAULT_VIEWPORT. */
export const NARROW_COLUMNS: number = room(DEFAULT_VIEWPORT).columns

/**
 * The box of cells for a picture of `size` drawn `columns` wide: rows to keep its aspect,
 * narrower when that would pass the viewport's height. The terminal fills
 * the box with the picture, so the box keeps the picture's shape. Where the
 * terminal draws the alt instead, the alt takes its own size.
 */
export function pictureBox(size: Size, columns: number, viewport: Viewport): Box {
  const limit = room(viewport)
  const rows = Math.max(1, Math.ceil((columns * size.height) / size.width / CELL_ASPECT))
  if (rows <= limit.rows) return { columns, rows }
  return { columns: clamp(Math.round((limit.rows * CELL_ASPECT * size.width) / size.height), 1, columns), rows: limit.rows }
}

// The steer

/** The width nudge of the steer, which the tests read: a guide, not a limit, and nothing enforces it. */
export const NARROW: string =
  'Keep each diagram narrow. It is drawn in a column that can be 80 characters wide, and a terminal that shows no pictures draws D2 as text, or shows only the source when that text is wider than the column. Lay it out top to bottom with at most three shapes side by side, keep each label line to about 20 characters, and put details in the prose around the diagram, not in its shapes and edges.'

/**
 * The system prompt section, the same text for every request of a load.
 *
 * It nudges toward a narrow diagram in fixed words. No pane size and no surface
 * enters the text: a section whose bytes changed with the pane would miss the
 * prompt cache at each resize. The guide's numbers are for the 76 columns that room()
 * leaves of an 80-column pane, measured on d2 0.10.1's text drawing: three
 * shapes side by side with 20-character labels take 69 columns and four with
 * 16-character labels 77, while `direction: right` takes 70 for a chain of
 * three labelled shapes and 99 for four.
 */
export function steerText(engine: DrawnEngine, policy: 'block' | 'steer', isCheckOn: boolean): string {
  const refused = policy === 'block' ? ', and outside the paths the user exempts, a file write that adds a Mermaid diagram or writes a .mmd or .mermaid file is refused' : ''
  return [
    '## Diagrams',
    '',
    'To show a diagram, write it in a fenced code block. The interface draws these as pictures:',
    '- `d2` for architecture, flows, sequence and state diagrams, and anything grouped in containers.',
    '- `nomnoml` for UML class diagrams and small graphs.',
    'Use `' + engine + '` when either fits. Draw every new diagram this way, never in Mermaid: Mermaid is not drawn here' + refused + '.',
    'When the user asks you to read, quote or edit an existing Mermaid file, do it: the interface shows a notice in place of each Mermaid diagram.',
    '',
    'Make each diagram easy to read: group related nodes in containers, label each edge with what it carries, and keep to about 20 nodes. Split a bigger picture into several diagrams.',
    NARROW,
    '- D2: `direction: down`, `a -> b: label`, a container as `name: { ... }`, a sequence diagram as `shape: sequence-diagram`.',
    '- nomnoml: `#direction: down`, `[a] -> [b]`, a class as `[Name|field: Type|method()]`, a nested diagram as `[api|[cache] -> [store]]`.',
    ...(isCheckOn
      ? ['', 'Before you write a diagram, run the check_diagram tool on its source and fix every error it reports. For D2 it also gives the width of the text drawing: when it says too wide, narrow the diagram and check again.']
      : []),
  ].join('\n')
}

// The drawing cache

export type Taken<V> = { readonly kind: 'ready'; readonly value: V } | { readonly kind: 'pending'; readonly drawing: Promise<V> }

/**
 * Drawings by key, the last `cap` kept, failures too, so a redraw costs
 * nothing and a broken diagram is drawn once. A drawing under way is shared
 * by every ask for its key. A key answered without its drawing (`late`) asks
 * for a redraw when it lands, once per key for the life of the cache: a
 * redraw asks every drawn instance again, so more instances on screen than
 * the cache keeps could otherwise redraw for ever.
 */
export class Drawings<V> {
  readonly #cap: number
  readonly #failed: (error: unknown) => V
  readonly #ready = new Map<string, V>()
  readonly #pending = new Map<string, Promise<V>>()
  readonly #late = new Set<string>()
  readonly #redrawn = new Set<string>()

  /** `failed` turns a drawing that rejects into a value, which is kept like any other. */
  constructor(cap: number, failed: (error: unknown) => V) {
    this.#cap = cap
    this.#failed = failed
  }

  /** The kept drawing for `key`, if any, now the last used. */
  kept(key: string): V | undefined {
    const kept = this.#ready.get(key)
    if (kept !== undefined) {
      this.#ready.delete(key)
      this.#ready.set(key, kept)
    }
    return kept
  }

  /** The kept drawing, the one under way, or a new one from `draw`; `redraw` runs when a late one lands. */
  take(key: string, draw: () => Promise<V>, redraw: () => void): Taken<V> {
    const kept = this.kept(key)
    if (kept !== undefined) return { kind: 'ready', value: kept }
    const under = this.#pending.get(key)
    if (under !== undefined) return { kind: 'pending', drawing: under }
    const drawing = draw()
      .catch((error: unknown) => this.#failed(error))
      .then((value) => {
        this.#pending.delete(key)
        this.#ready.set(key, value)
        const oldest = this.#ready.keys().next()
        if (this.#ready.size > this.#cap && oldest.done !== true) this.#ready.delete(oldest.value)
        if (this.#late.delete(key) && !this.#redrawn.has(key)) {
          this.#redrawn.add(key)
          // Bounded, oldest first out: a key dropped here could redraw once more.
          const first = this.#redrawn.values().next()
          if (this.#redrawn.size > this.#cap * 64 && first.done !== true) this.#redrawn.delete(first.value)
          try {
            redraw()
          } catch {
            // A refused redraw leaves the source in place until the site is drawn again.
          }
        }
        return value
      })
    this.#pending.set(key, drawing)
    return { kind: 'pending', drawing }
  }

  /** take, as a promise of the drawing. */
  when(key: string, draw: () => Promise<V>, redraw: () => void): Promise<V> {
    const taken = this.take(key, draw, redraw)
    return taken.kind === 'ready' ? Promise.resolve(taken.value) : taken.drawing
  }

  /** Marks a key answered without its drawing. Returns the drawing when it landed meanwhile, so the ask can use it. */
  late(key: string): V | undefined {
    const kept = this.#ready.get(key)
    if (kept !== undefined) return kept
    if (this.#pending.has(key)) this.#late.add(key)
    return undefined
  }
}
