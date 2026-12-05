import type { On, RenderElement } from 'claude-code'
import { expect, mock, test, type Engine, type MockClock } from 'claude-code/testing'
import {
  addsMermaid,
  alignWide,
  cells,
  countMermaid,
  Drawings,
  editedText,
  exemptRoot,
  hasUnquotedMermaid,
  isInside,
  isWide,
  keepRead,
  lexicalJoin,
  mermaidRead,
  pictureBox,
  pictureColumns,
  fitsWidth,
  NARROW,
  READ_KEPT,
  scanFences,
  splitReply,
  steerText,
  svgSize,
  withoutMermaid,
} from '../hooks/features/diagrams.lib'

const PLUGIN = 'cc-modpack'
const NOTICE = 'Mermaid diagram not drawn (cc-modpack Diagrams draws D2 and nomnoml).'
const TOO_WIDE = 'Too wide to draw here.'
const ADDS_FENCE = 'Refused by Diagrams: this adds a Mermaid diagram (a mermaid code fence), which is not drawn here. Draw it in a d2 or nomnoml fence instead.'
const MERMAID_FILE = 'Refused by Diagrams: this writes a Mermaid file (.mmd or .mermaid). Write the diagram as D2 (.d2) or nomnoml (.nomnoml) instead.'
const F = '```'
const MERMAID = F + 'mermaid\ngraph TD\n  A --> B\n' + F + '\n'

// Pure logic

test('scanFences reads backtick and tilde fences, the first word of the info string lower-cased, and where each ends', () => {
  const text = 'intro\n' + F + 'D2 title="x"\na -> b\n' + F + '`\n~~~~nomnoml\n[a]\n~~~\n~~~~\ntail\n'
  const fences = scanFences(text)
  expect(fences.map((f) => [f.language, f.source, f.isClosed, f.isTopLevel])).toEqual([
    ['d2', 'a -> b', true, true],
    ['nomnoml', '[a]\n~~~', true, true],
  ])
  expect(text.slice(fences[0]?.start, fences[0]?.end)).toBe(F + 'D2 title="x"\na -> b\n' + F + '`\n')
  expect(text.slice(fences[1]?.end ?? 0)).toBe('tail\n')
})

test('scanFences: a fence in a fence is content, an inline triple backtick is no fence, an unclosed fence runs to the end, and a list or quote fence is nested', () => {
  expect(scanFences('~~~md\n' + F + 'mermaid\nx\n' + F + '\n~~~\n').map((f) => f.language)).toEqual(['md'])
  expect(scanFences(F + 'mermaid' + F + ' and more\n')).toEqual([])
  const open = scanFences('a\n' + F + 'mermaid\nA --> B')
  expect(open.map((f) => [f.language, f.isClosed, f.end])).toEqual([['mermaid', false, 20]])
  // A quoted fence left open ends with its quote.
  expect(scanFences('> ' + F + 'mermaid\n> A\nplain\n').map((f) => [f.source, f.isClosed, f.end])).toEqual([['> A', false, 17]])
  const nested = scanFences('- item\n    ' + F + 'mermaid\n    A\n    ' + F + '\n> ' + F + 'd2\n> a\n> ' + F + '\n1. ' + F + 'nomnoml\n')
  expect(nested.map((f) => [f.language, f.isTopLevel, f.prefix, f.isClosed])).toEqual([['mermaid', false, '    ', true], ['d2', false, '> ', true], ['nomnoml', false, '1. ', false]])
  expect(scanFences('   ' + F + 'd2\r\n   a -> b\r\n   ' + F + '\r\n').map((f) => [f.source, f.isTopLevel])).toEqual([['a -> b', true]])
})

test('adds: a call adds Mermaid only when the file holds more fences after it', () => {
  const doc = '# Doc\n\n' + MERMAID + '\nText.\n'
  // A rewrite that keeps the fence the file already holds adds none.
  expect(addsMermaid(doc, doc.replace('Text.', 'Better text.'))).toBe(false)
  expect(addsMermaid(doc, doc + '\n' + MERMAID)).toBe(true)
  expect(addsMermaid('', MERMAID)).toBe(true)
  expect(addsMermaid(MERMAID, '')).toBe(false)
  // An Edit that turns an existing fence into Mermaid adds one, though new_string holds no fence.
  const js = 'x\n' + F + 'js\nA --> B\n' + F + '\n'
  const after = editedText(js, 'js', 'mermaid', false)
  expect(after).toBe('x\n' + F + 'mermaid\nA --> B\n' + F + '\n')
  expect(addsMermaid(js, after ?? '')).toBe(true)
  expect(addsMermaid('js', 'mermaid')).toBe(false)
})

test('mermaidRead keeps a Mermaid file whole and the Mermaid bodies of a Markdown file, and nothing of any other file or record', () => {
  const text = (content: string) => ({ type: 'text', file: { filePath: '/w/x', content, numLines: 1, startLine: 1, totalLines: 1 } })
  expect(mermaidRead('/w/flow.MMD', text('graph TD\r\n  A --> B\r\n'))).toBe('graph TD\n  A --> B\n')
  expect(mermaidRead('/w/flow.mermaid', text('graph LR'))).toBe('graph LR')
  const doc = '# Doc\n' + MERMAID + 'Text.\n' + F + 'd2\na -> b\n' + F + '\n' + F + 'mermaid\nC --> D\n' + F + '\n'
  expect(mermaidRead('/w/doc.md', text(doc))).toBe('graph TD\n  A --> B\0C --> D')
  expect(mermaidRead('/w/doc.md', text('# No diagram\n'))).toBe('')
  expect(mermaidRead('/w/notes.txt', text(MERMAID))).toBe('')
  expect(mermaidRead('/w/flow.mmd', { type: 'image', file: { base64: '', type: 'image/png', originalSize: 0 } })).toBe('')
  expect(mermaidRead('/w/flow.mmd', 'ran')).toBe('')
})

test('keepRead parts reads with a NUL, keeps the newest READ_KEPT characters, and says when it cut', () => {
  expect([keepRead('', ''), keepRead('a', ''), keepRead('', 'a'), keepRead('a', 'b')]).toEqual([
    { text: '', isCut: false },
    { text: 'a', isCut: false },
    { text: 'a', isCut: false },
    { text: 'a\0b', isCut: false },
  ])
  // Compared by length and ends, so a failure reports a short diff.
  const most = 'x'.repeat(READ_KEPT - 2)
  const fits = keepRead(most, 'y')
  expect([fits.text.length, fits.text.startsWith('xx'), fits.text.endsWith('x\0y'), fits.isCut]).toEqual([READ_KEPT, true, true, false])
  const over = keepRead(most, 'yz')
  expect([over.text.length, over.text.endsWith('x\0yz'), over.isCut]).toEqual([READ_KEPT, true, true])
  const alone = keepRead('', 'q' + 'y'.repeat(READ_KEPT))
  expect([alone.text.length, alone.text.startsWith('yy'), alone.isCut]).toEqual([READ_KEPT, true, true])
})

test('hasUnquotedMermaid: a fence whose body, trimmed, occurs in the sources read is a quote; an edited, empty or unread one is not', () => {
  const read = 'graph TD\n  A --> B\n\0C --> D'
  expect(hasUnquotedMermaid('Here:\n' + MERMAID, read)).toBe(false)
  expect(hasUnquotedMermaid(F + 'mermaid\n\n  graph TD\n  A --> B  \n' + F + '\n', read)).toBe(false)
  expect(hasUnquotedMermaid(F + 'mermaid\nC --> D\n' + F + '\nand ' + F + 'd2\na -> b\n' + F + '\n', read)).toBe(false)
  expect(hasUnquotedMermaid(MERMAID.replace('A --> B', 'A --> C'), read)).toBe(true)
  expect(hasUnquotedMermaid(MERMAID, '')).toBe(true)
  expect(hasUnquotedMermaid(F + 'mermaid\n   \n' + F + '\n', read)).toBe(true)
  // A body that spans two reads quotes neither.
  expect(hasUnquotedMermaid(F + 'mermaid\nA --> B\nC --> D\n' + F + '\n', 'graph TD\n  A --> B\0C --> D')).toBe(true)
  // One quote beside a new diagram still holds a new one.
  expect(hasUnquotedMermaid(MERMAID + F + 'mermaid\nE --> F\n' + F + '\n', read)).toBe(true)
})

test('editedText applies the first match or every one, and says null when old_string is empty or absent', () => {
  expect(editedText('a b a', 'a', 'c', false)).toBe('c b a')
  expect(editedText('a b a', 'a', 'c', true)).toBe('c b c')
  expect(editedText('a b a', 'z', 'c', false)).toBe(null)
  expect(editedText('a b a', '', 'c', false)).toBe(null)
})

test('withoutMermaid puts one notice line in each Mermaid fence\'s place, keeping its list or quote, and leaves the rest', () => {
  const text = 'Before\n' + MERMAID + '- one\n  ' + F + 'mermaid\n  A\n  ' + F + '\n> ' + F + 'mermaid\n> B\n' + F + 'd2\na -> b\n' + F + '\nafter'
  const out = withoutMermaid(text, 'NOTE')
  expect(out).toBe('Before\nNOTE\n- one\n  NOTE\n> NOTE\n' + F + 'd2\na -> b\n' + F + '\nafter')
  expect(countMermaid(out)).toBe(0)
  expect(withoutMermaid('no fences', 'NOTE')).toBe('no fences')
  expect(withoutMermaid('x\n' + F + 'mermaid\nA', 'NOTE')).toBe('x\nNOTE')
})

/** mulberry32: a seeded generator, so a failing case can be run again. */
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

const PIECES: readonly string[] = [
  'Some prose.\n',
  '\n',
  F + 'd2\na -> b: calls\n' + F + '\n',
  F + 'nomnoml\n[a] -> [b]\n' + F + '\n',
  F + 'mermaid\ngraph TD\n' + F + '\n',
  '~~~d2\nx -> y\n~~~\n',
  F + 'ts\nconst a = 1\n' + F + '\n',
  '- item\n  ' + F + 'd2\n  a -> b\n  ' + F + '\n',
  '> ' + F + 'nomnoml\n> [a]\n> ' + F + '\n',
  '   ' + F + 'D2 x\nlabel\n' + F + '\n',
  'inline ' + F + 'd2' + F + ' here\n',
  F + 'd2\nunclosed -> fence\n',
]

test('property: a split reply joins back to the reply, and each diagram is a closed top-level d2 or nomnoml fence', () => {
  const seed = 0xd1a9
  const random = generator(seed)
  let diagrams = 0
  for (let n = 0; n < 2000; n += 1) {
    const count = Math.floor(random() * 8)
    const text = Array.from({ length: count }, () => PIECES[Math.floor(random() * PIECES.length)] ?? '').join('')
    const where = 'seed ' + seed + ' case ' + n
    const segments = splitReply(text)
    expect([where, segments.map((s) => s.text).join('')]).toEqual([where, text])
    for (const segment of segments) {
      if (segment.kind !== 'diagram') continue
      diagrams += 1
      const [fence] = scanFences(segment.text)
      expect([where, fence?.language, fence?.isClosed, fence?.isTopLevel, fence?.source]).toEqual([where, segment.engine, true, true, segment.source])
    }
    expect([where, countMermaid(withoutMermaid(text, 'NOTE'))]).toEqual([where, 0])
  }
  expect(diagrams).toBeGreaterThan(1000)
})

test('svgSize reads the root viewBox, else width and height, else nothing', () => {
  expect(svgSize('<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 677 268"><svg width="1" height="1"></svg></svg>')).toEqual({ width: 677, height: 268 })
  expect(svgSize('<svg version="1.1" width="82.0" height="232.0" xmlns="x">')).toEqual({ width: 82, height: 232 })
  expect(svgSize('<svg viewBox="0,0,40,20">')).toEqual({ width: 40, height: 20 })
  expect(svgSize('<svg width="100%" height="50">')).toBe(null)
  expect(svgSize('no svg')).toBe(null)
})

test('the picture box takes the columns its own width needs, keeps its shape, and fits the viewport', () => {
  const wide = { columns: 120, rows: 40 }
  // Two boxes (d2, 677 px wide) take 68 columns, not the whole width.
  expect(pictureColumns({ width: 677, height: 268 }, wide)).toBe(68)
  expect(pictureColumns({ width: 40, height: 20 }, wide)).toBe(12)
  expect(pictureColumns({ width: 9000, height: 20 }, wide)).toBe(116)
  expect(pictureColumns(null, { columns: 60, rows: 20 })).toBe(56)
  // A tall picture keeps its shape by taking fewer columns, so its PNG is drawn no wider than its box.
  expect(pictureColumns({ width: 400, height: 4000 }, wide)).toBe(7)
  expect(pictureBox({ width: 680, height: 269 }, 68, wide)).toEqual({ columns: 68, rows: 14 })
  expect(pictureBox({ width: 400, height: 4000 }, 40, wide)).toEqual({ columns: 7, rows: 36 })
  // A text drawing stands for the picture only where no line wraps.
  expect(fitsWidth('┌─┐\n└─┘', { columns: 7, rows: 10 })).toBe(true)
  expect(fitsWidth('┌──┐\n└──┘', { columns: 7, rows: 10 })).toBe(false)
})

test('paths: an exempt path resolves by its root, a join folds "." and ".." by spelling, and inside means under, not a shared prefix', () => {
  expect(exemptRoot({ root: 'home', path: 'src/elegant-mermaid' }, '/home/u/', '/w')).toBe('/home/u/src/elegant-mermaid')
  expect(exemptRoot({ root: 'home', path: 'x' }, undefined, '/w')).toBe(null)
  expect(exemptRoot({ root: 'absolute', path: 'opt/m' }, '/home/u', '/w')).toBe('/opt/m')
  expect(lexicalJoin('/a/b', ['new', '..', '..', 'c', '.', 'd'])).toBe('/a/c/d')
  expect(lexicalJoin('/a', ['..', '..', '..', 'etc'])).toBe('/etc')
  expect(isInside('/a/b/c', '/a/b')).toBe(true)
  expect(isInside('/a/b', '/a/b/')).toBe(true)
  expect(isInside('/a/bc', '/a/b')).toBe(false)
  expect(isInside('/anything', '/')).toBe(true)
})

// d2 0.10.1's text drawings of Korean labels, as d2 wrote them: every character has one cell.
const WIDE_RIGHT = [
  '┌──────────┐                 ┌───────────┐',
  '│   사용자    │───────요청───────▶│  API 서버   │',
  '│          │                 │           │',
  '└──────────┘                 └───────────┘',
].join('\n')
const WIDE_RIGHT_ALIGNED = [
  '┌──────────┐                 ┌───────────┐',
  '│  사용자  │──────요청──────▶│ API 서버  │',
  '│          │                 │           │',
  '└──────────┘                 └───────────┘',
].join('\n')
const WIDE_DOWN = [
  ' ┌──────────┐',
  ' │   사용자    │',
  ' │          │',
  ' └──────────┘',
  '      │      ',
  '     요청      ',
  '      │      ',
  '      ▼      ',
  '┌───────────┐',
  '│  API 서버   │',
  '│           │',
  '└───────────┘',
].join('\n')
const WIDE_DOWN_ALIGNED = [
  ' ┌──────────┐',
  ' │  사용자  │',
  ' │          │',
  ' └──────────┘',
  '      │      ',
  '    요청     ',
  '      │      ',
  '      ▼      ',
  '┌───────────┐',
  '│ API 서버  │',
  '│           │',
  '└───────────┘',
].join('\n')

test('a wide character takes two cells: Hangul, kana, CJK, fullwidth forms and emoji, but no box-drawing character, and a text drawing fits by its cells', () => {
  for (const char of ['한', 'あ', 'ア', '漢', 'Ａ', '、', '😀']) expect([char, isWide(char)]).toEqual([char, true])
  for (const char of ['a', ' ', 'é', '─', '│', '▶', 'ｱ']) expect([char, isWide(char)]).toEqual([char, false])
  expect(cells('│ API 서버 │')).toBe(12)
  // 12 cells in 10 characters: the viewport keeps 4 columns for the reply's indent.
  expect(fitsWidth('│ API 서버 │', { columns: 16, rows: 10 })).toBe(true)
  expect(fitsWidth('│ API 서버 │', { columns: 15, rows: 10 })).toBe(false)
})

test("alignWide puts the wide labels of D2's text drawing back on the grid: each row takes the cells D2 gave it, and a drawing with no wide label is kept", () => {
  for (const [raw, aligned] of [[WIDE_RIGHT, WIDE_RIGHT_ALIGNED], [WIDE_DOWN, WIDE_DOWN_ALIGNED]] as const) {
    expect(alignWide(raw)).toBe(aligned)
    expect(aligned.split('\n').map(cells)).toEqual(raw.split('\n').map((row) => [...row].length))
  }
  const plain = '┌─────┐     ┌─────┐\n│ web │────▶│ api │\n└─────┘     └─────┘'
  expect(alignWide(plain)).toBe(plain)
})

test('alignWide takes padding from further right when a label has none beside it, keeps a cell between two labels, and leaves a row with no padding', () => {
  // The corner hugs the label, so the cells go from the padding before the next edge.
  expect(alignWide('┌한글┘  │')).toBe('┌한글┘│')
  expect(alignWide(' 한글   한글 ')).toBe('한글 한글')
  // Two labels wider than their row: d2 0.10.1 wrote this row for two edges 13 cells apart.
  expect(alignWide(' 읽기/쓰기 요청     읽기/쓰기 요청 ')).toBe('읽기/쓰기 요청 읽기/쓰기 요청')
  expect(alignWide('│한글│')).toBe('│한글│')
})

const READ_QUOTE_EDIT = 'When the user asks you to read, quote or edit an existing Mermaid file, do it: the interface shows a notice in place of each Mermaid diagram.'

test('the steer asks for D2 or nomnoml for every new diagram, never Mermaid, and lets an existing Mermaid file be read, quoted or edited', () => {
  expect(steerText('d2', 'block', false).split('\n').slice(0, 8)).toEqual([
    '## Diagrams',
    '',
    'To show a diagram, write it in a fenced code block. The interface draws these as pictures:',
    '- `d2` for architecture, flows, sequence and state diagrams, and anything grouped in containers.',
    '- `nomnoml` for UML class diagrams and small graphs.',
    'Use `d2` when either fits. Draw every new diagram this way, never in Mermaid: Mermaid is not drawn here, and outside the paths the user exempts, a file write that adds a Mermaid diagram or writes a .mmd or .mermaid file is refused.',
    READ_QUOTE_EDIT,
    '',
  ])
  expect(steerText('nomnoml', 'steer', true).split('\n').slice(5, 7)).toEqual([
    'Use `nomnoml` when either fits. Draw every new diagram this way, never in Mermaid: Mermaid is not drawn here.',
    READ_QUOTE_EDIT,
  ])
})

test('the steer names the default engine, nudges toward a narrow diagram drawn top to bottom, holds no Mermaid fence, and names check_diagram only with Diagram check on', () => {
  for (const engine of ['d2', 'nomnoml'] as const) {
    for (const policy of ['block', 'steer'] as const) {
      for (const isCheckOn of [true, false]) {
        const text = steerText(engine, policy, isCheckOn)
        expect(text).toContain('Use `' + engine + '` when either fits.')
        expect(text).toContain(READ_QUOTE_EDIT)
        expect(text.split('\n')).toContain(NARROW)
        expect(text).toContain('- D2: `direction: down`')
        expect(text).toContain('- nomnoml: `#direction: down`')
        expect(text).not.toContain('direction: right')
        expect(text.includes('check_diagram')).toBe(isCheckOn)
        expect(text.includes('is refused')).toBe(policy === 'block')
        expect(countMermaid(text)).toBe(0)
        expect(scanFences(text)).toEqual([])
      }
    }
  }
})

test('the drawing cache keeps failures, shares a drawing under way, and redraws once per key when a late one lands', async () => {
  const failed = (error: unknown) => 'failed: ' + String(error)
  const cache = new Drawings<string>(2, failed)
  let draws = 0
  let redraws = 0
  const redraw = () => {
    redraws += 1
  }
  let open = (value: string) => {
    void value
  }
  const gate = new Promise<string>((resolve) => {
    open = resolve
  })
  const first = cache.take('a', () => ((draws += 1), gate), redraw)
  const second = cache.take('a', () => ((draws += 1), gate), redraw)
  if (first.kind !== 'pending' || second.kind !== 'pending') throw new Error('expected drawings under way')
  expect(second.drawing).toBe(first.drawing)
  expect(cache.late('a')).toBe(undefined)
  open('drawn a')
  expect(await first.drawing).toBe('drawn a')
  expect([draws, redraws]).toEqual([1, 1])
  expect(cache.take('a', () => Promise.resolve('again'), redraw)).toEqual({ kind: 'ready', value: 'drawn a' })
  // A failure is kept like a drawing.
  const broken = cache.take('b', () => Promise.reject(new Error('boom')), redraw)
  if (broken.kind !== 'pending') throw new Error('expected a drawing under way')
  expect(await broken.drawing).toBe('failed: Error: boom')
  expect(cache.take('b', () => Promise.resolve('never'), redraw)).toEqual({ kind: 'ready', value: 'failed: Error: boom' })
  // Two are kept, so "c" drops "a", used longest ago. "a" drawn again after a late answer redraws no more.
  const third = cache.take('c', () => Promise.resolve('drawn c'), redraw)
  if (third.kind !== 'pending') throw new Error('expected a drawing under way')
  await third.drawing
  expect(cache.take('a', () => Promise.resolve('drawn a twice'), redraw).kind).toBe('pending')
  cache.late('a')
  const again = cache.take('a', () => Promise.resolve('x'), redraw)
  if (again.kind !== 'pending') throw new Error('expected a drawing under way')
  await again.drawing
  expect(redraws).toBe(1)
  // late answers a drawing that landed meanwhile.
  expect(cache.late('a')).toBe('drawn a twice')
})

// Through the engine

const SVG = '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 677 268"><rect x="10" y="10" width="200" height="80" fill="#cccccc"/></svg>'
const TXT = '┌─────┐     ┌─────┐\n│ web │────▶│ api │\n└─────┘     └─────┘\n'
const D2 = 'direction: right\nweb -> api: calls\n'
const NOMNOML = '[web] -> [api]\n'
const VIEW = { columns: 100, rows: 40 }
const SECTION_ID = PLUGIN + ':diagrams'
const ON = { diagrams: true } as const

type D2Answer = { readonly svg: string | Error; readonly txt: string | Error; readonly lateMs?: number }

/**
 * The world beneath the pack: d2 answering from `answer`, a font that reads
 * as empty bytes (resvg then draws no text), files from `files`, and the
 * runs d2 made. A d2 failure is exit 1 with `err:` lines, as d2 writes them.
 */
function world(on: On, answer: D2Answer, files: Readonly<Record<string, string>> = {}): { readonly runs: string[] } {
  const runs: string[] = []
  on('process.run', ($$, e) => {
    const format = e.argv[e.argv.indexOf('--stdout-format') + 1] ?? ''
    runs.push(format)
    const out = format === 'txt' ? answer.txt : answer.svg
    if (out instanceof Error) {
      if (out.message.includes('ENOENT')) return { deny: out.message }
      return { value: { exitCode: 1, stdout: '', stderr: out.message, isStdoutTruncated: false, isStderrTruncated: false } }
    }
    return { value: { exitCode: 0, stdout: out, stderr: '', isStdoutTruncated: false, isStderrTruncated: false } }
  })
  on('fs.read', ($$, e) => {
    if (e.path.endsWith('/NotoSans-Regular.ttf')) return { value: { base64: '' } }
    const text = files[e.path]
    if (text === undefined) throw new Error('fs.read ' + e.path + ' failed: ENOENT')
    return { value: text }
  })
  return { runs }
}

const codeBlock = ($: Engine, language: string, source: string, isClosed = true, viewport = VIEW) =>
  $.ui.mount({ plugin: PLUGIN, surface: 'terminal', component: 'CodeBlock', props: { language, source, isClosed }, viewport })

const modpack = async ($: Engine): Promise<string> =>
  (await $.command.run({ command: 'modpack', args: '', origin: { kind: 'composer' }, presentation: { isFullscreen: false, columns: 140 } })).text ?? ''

/** Resolves once the pack has asked for `count` redraws in all: a picture lands after the answer it follows. */
function redraws(on: On): (count: number) => Promise<void> {
  let seen = 0
  const waiting: { readonly count: number; readonly resolve: () => void }[] = []
  on('ui.invalidate', ($, e, next) => {
    seen += 1
    for (const wait of waiting) if (seen >= wait.count) wait.resolve()
    return next(e)
  })
  return (count) => (seen >= count ? Promise.resolve() : new Promise<void>((resolve) => waiting.push({ count, resolve })))
}

/** What reached the engine's own CodeBlock beneath the pack: the source of each ask the pack passed on. */
function beneath(on: On): string[] {
  const asked: string[] = []
  on('ui.render', { component: 'CodeBlock' }, ($$, e, next) => {
    asked.push(e.props.source)
    return next(e)
  })
  return asked
}

test('off: no section, fences draw as the engine draws them, and Mermaid passes', async ($, on) => {
  const { runs } = world(on, { svg: SVG, txt: TXT })
  const asked = beneath(on)
  on('prompt.compose', () => ({ sections: [] }))
  on('tool.call', () => ({ result: 'ran' }))
  on('turn.complete', ($$, e) => ({ text: e.answer }))
  const submitted: string[] = []
  on('prompt.submit', ($$, e) => (submitted.push(e.text), { text: e.text }))
  const composed = await $.prompt.compose({ model: 'm', promptModel: 'm', surfaces: [], tools: [], outputStyle: null, traits: [] })
  expect(composed.sections).toEqual([])
  const ui = await codeBlock($, 'd2', D2)
  expect(await ui.keepsBeneath()).toBe(true)
  await codeBlock($, 'mermaid', 'graph TD')
  expect(asked).toEqual([D2, 'graph TD'])
  expect(runs).toEqual([])
  expect((await $.tool.call({ tool: 'Write', file_path: '/work/a.md', content: MERMAID })).deny).toBe(undefined)
  await $.turn.complete({ answer: MERMAID, durationMs: 1, isAborted: false, turnId: 't1', reason: 'answer' })
  expect(submitted).toEqual([])
})

test('the steer rides last as session text, the same bytes each time', { options: ON }, async ($, on) => {
  on('prompt.compose', () => ({ sections: [{ id: 'intro', text: 'Base.', scope: 'shared' }] }))
  const compose = () => $.prompt.compose({ model: 'claude-opus-5-5', promptModel: 'claude-opus-5-5', surfaces: [], tools: [], outputStyle: null, traits: [] })
  const first = await compose()
  expect(first.sections.at(-1)).toEqual({ id: SECTION_ID, text: steerText('d2', 'block', false), scope: 'session' })
  expect((await compose()).sections).toEqual(first.sections)
})

test('the steer follows the settings', { options: { diagrams: true, diagram_check: true, diagrams_default_engine: 'nomnoml', diagrams_mermaid_policy: 'steer' } }, async ($, on) => {
  on('prompt.compose', () => ({ sections: [] }))
  const composed = await $.prompt.compose({ model: 'm', promptModel: 'm', surfaces: [], tools: [], outputStyle: null, traits: [] })
  expect(composed.sections).toEqual([{ id: SECTION_ID, text: steerText('nomnoml', 'steer', true), scope: 'session' }])
})

test('terminal: a closed d2 fence draws as a picture with its text drawing as the alt, sized by its own width, and a redraw runs nothing', { options: ON }, async ($, on) => {
  const { runs } = world(on, { svg: SVG, txt: TXT })
  const asked = beneath(on)
  const redrawn = redraws(on)
  mock.clock(on)
  const ui = await codeBlock($, 'd2', D2)
  // The text drawing answers; the picture follows with one redraw.
  await redrawn(1)
  const image = await ui.find({ type: 'Image' })
  // 677 px wide: 68 columns, a 680 px PNG about 269 px tall, so 14 rows.
  expect([image?.props['columns'], image?.props['rows'], image?.props['alt']]).toEqual([68, 14, TXT.trimEnd()])
  const source = image?.props['source']
  expect(typeof source === 'object' && source !== null && 'png' in source).toBe(true)
  expect(asked).toEqual([])
  expect(runs.sort()).toEqual(['svg', 'svg', 'txt'])
  await ui.redraw()
  await codeBlock($, 'd2', D2)
  expect(runs.length).toBe(3)
  // While it streams, the fence shows as the engine draws it.
  await codeBlock($, 'd2', '', false)
  expect(asked).toEqual([''])
})

test('terminal: the D2 layout and theme settings reach every d2 run', { options: { diagrams: true, diagrams_d2_layout: 'elk', diagrams_d2_theme: 3 } }, async ($, on) => {
  const argvs: string[] = []
  on('process.run', ($$, e) => {
    argvs.push(e.argv.join(' '))
    const format = e.argv[e.argv.indexOf('--stdout-format') + 1]
    return { value: { exitCode: 0, stdout: format === 'txt' ? TXT : SVG, stderr: '', isStdoutTruncated: false, isStderrTruncated: false } }
  })
  on('fs.read', () => ({ value: { base64: '' } }))
  const redrawn = redraws(on)
  mock.clock(on)
  await codeBlock($, 'd2', D2)
  await redrawn(1)
  expect(argvs.length).toBe(3)
  for (const argv of argvs) expect([argv.includes('--layout elk'), argv.includes('--theme 3')]).toEqual([true, true])
})

test("terminal: a nomnoml fence draws its picture in-process, with d2's text drawing of it as the answer and as the alt", { options: ON }, async ($, on) => {
  const { runs } = world(on, { svg: SVG, txt: TXT })
  const redrawn = redraws(on)
  mock.clock(on)
  const asked = beneath(on)
  const ui = await codeBlock($, 'nomnoml', NOMNOML)
  // The text drawing answers; the picture follows with one redraw.
  expect(asked).toEqual([])
  expect(await ui.drawn()).toMatchObject({ type: 'Text', children: [TXT.trimEnd()] })
  await redrawn(1)
  const image = await ui.find({ type: 'Image' })
  expect(image?.props['alt']).toBe(TXT.trimEnd())
  // d2 ran once, for the text: nomnoml drew the SVG itself.
  expect(runs).toEqual(['txt'])
})

test('terminal: without d2 a nomnoml fence shows as written, with its picture, a receipt and no line under the source', { options: ON }, async ($, on) => {
  const enoent = new Error('cc-modpack: $.process.run(d2) failed to start: ENOENT: Executable not found in $PATH: "d2"')
  world(on, { svg: enoent, txt: enoent })
  mock.clock(on)
  mock.env(on, {})
  on('settings.read', () => ({ value: {} }))
  const asked = beneath(on)
  const redrawn = redraws(on)
  const ui = await codeBlock($, 'nomnoml', NOMNOML)
  expect(asked).toEqual([NOMNOML])
  expect(await ui.find({ type: 'Text', text: /could not draw/ })).toBe(undefined)
  await redrawn(1)
  expect((await ui.find({ type: 'Image' }))?.props['alt']).toBe(NOMNOML)
  expect(await modpack($)).toMatch(/Diagrams +on, fell back: nomnoml text drawing unavailable: a nomnoml text drawing is made by d2: d2 is not on PATH/)
})

test('terminal: no answer waits for the picture: past the deadline the source shows, then the text drawing, then the picture', { options: ON }, async ($, on) => {
  const clock = mock.clock(on)
  const asked = beneath(on)
  let open = () => {}
  const d2Answers = new Promise<void>((resolve) => {
    open = resolve
  })
  const redrawn = redraws(on)
  on('process.run', async ($$, e) => {
    await d2Answers
    const format = e.argv[e.argv.indexOf('--stdout-format') + 1]
    return { value: { exitCode: 0, stdout: format === 'txt' ? TXT : SVG, stderr: '', isStdoutTruncated: false, isStderrTruncated: false } }
  })
  on('fs.read', () => ({ value: { base64: '' } }))
  const mounting = codeBlock($, 'd2', D2)
  await clock.settle()
  await clock.advance(300)
  expect(asked).toEqual([D2])
  open()
  const ui = await mounting
  // One redraw as the text drawing lands, one as the picture does.
  await redrawn(2)
  expect((await ui.find({ type: 'Image' }))?.props['alt']).toBe(TXT.trimEnd())
  expect(asked).toEqual([D2])
})

test('terminal: a text drawing wider than the viewport gives way to the source under a dim line that says why, as the answer and as the alt', { options: ON }, async ($, on) => {
  world(on, { svg: SVG, txt: TXT })
  const redrawn = redraws(on)
  mock.clock(on)
  const asked = beneath(on)
  const ui = await codeBlock($, 'd2', D2, true, { columns: 20, rows: 40 })
  expect(asked).toEqual([D2])
  expect(await ui.drawn()).toMatchObject({ type: 'Box', children: [{ type: 'Text', props: { dimColor: true }, children: [TOO_WIDE] }, {}] })
  await redrawn(1)
  expect((await ui.find({ type: 'Image' }))?.props['alt']).toBe(TOO_WIDE + '\n' + D2)
})

test("terminal: D2's text drawing has its wide labels back on the grid, as the answer and as the alt", { options: ON }, async ($, on) => {
  world(on, { svg: SVG, txt: WIDE_RIGHT + '\n' })
  const redrawn = redraws(on)
  mock.clock(on)
  const ui = await codeBlock($, 'd2', D2)
  expect(await ui.drawn()).toMatchObject({ type: 'Text', children: [WIDE_RIGHT_ALIGNED] })
  await redrawn(1)
  expect((await ui.find({ type: 'Image' }))?.props['alt']).toBe(WIDE_RIGHT_ALIGNED)
})

test("terminal: an SVG past the cap leaves D2's text drawing, with a receipt", { options: ON }, async ($, on) => {
  on('process.run', ($$, e) => {
    const isSvg = e.argv[e.argv.indexOf('--stdout-format') + 1] === 'svg'
    return { value: { exitCode: 0, stdout: isSvg ? SVG : TXT, stderr: '', isStdoutTruncated: isSvg, isStderrTruncated: false } }
  })
  const redrawn = redraws(on)
  mock.clock(on)
  mock.env(on, {})
  on('settings.read', () => ({ value: {} }))
  const ui = await codeBlock($, 'd2', D2)
  await redrawn(1)
  expect(await ui.drawn()).toMatchObject({ type: 'Text', children: [TXT.trimEnd()] })
  expect(await modpack($)).toMatch(/Diagrams +on, fell back: d2 drawing unavailable: the SVG is over 131,072 characters/)
})

test('terminal: a d2 error shows the source and where the error is, with no receipt', { options: ON }, async ($, on) => {
  const broken = new Error('err: failed to compile -: -:2:4: maps must be terminated with }\n')
  world(on, { svg: broken, txt: broken })
  mock.clock(on)
  mock.env(on, {})
  on('settings.read', () => ({ value: {} }))
  const asked = beneath(on)
  const redrawn = redraws(on)
  const ui = await codeBlock($, 'd2', 'a: {\n  b\n')
  // The failed picture lands as the same source, drawn again once.
  await redrawn(1)
  expect(asked).toEqual(['a: {\n  b\n', 'a: {\n  b\n'])
  expect((await ui.find({ type: 'Text', text: /found an error/ }))?.text).toBe('d2 found an error at 2:4: maps must be terminated with }')
  expect(await modpack($)).toMatch(/Diagrams +on\n/)
})

test('terminal: without d2 the source shows with why, and /modpack keeps the receipt', { options: ON }, async ($, on) => {
  const enoent = new Error('cc-modpack: $.process.run(d2) failed to start: ENOENT: Executable not found in $PATH: "d2"')
  world(on, { svg: enoent, txt: enoent })
  mock.clock(on)
  mock.env(on, {})
  on('settings.read', () => ({ value: {} }))
  const asked = beneath(on)
  const redrawn = redraws(on)
  const ui = await codeBlock($, 'd2', D2)
  await redrawn(1)
  expect(asked).toEqual([D2, D2])
  expect((await ui.find({ type: 'Text', text: /could not draw/ }))?.text).toMatch(/^d2 could not draw it: d2 is not on PATH/)
  expect(await modpack($)).toMatch(/Diagrams +on, fell back: d2 drawing unavailable: d2 is not on PATH/)
})

test('terminal: a Mermaid fence is a one-line notice as it opens and once it closes, and its source never reaches the engine', { options: ON }, async ($, on) => {
  const asked = beneath(on)
  for (const isClosed of [false, true]) {
    const ui = await codeBlock($, 'mermaid', isClosed ? 'graph TD\n  A --> B' : '', isClosed)
    expect(await ui.drawn()).toMatchObject({ type: 'Text', props: { dimColor: true }, children: [NOTICE] })
  }
  expect(asked).toEqual([])
})

test('terminal: the reply text loses its Mermaid fences to the notice, and keeps every other fence for the CodeBlock asks', { options: ON }, async ($, on) => {
  const seen: string[] = []
  on('ui.render', { component: 'AssistantMessage' }, ($$, e, next) => (seen.push(e.props.text), next(e)))
  const text = 'Here:\n' + MERMAID + F + 'd2\na -> b\n' + F + '\n'
  await $.ui.mount({ plugin: PLUGIN, surface: 'terminal', component: 'AssistantMessage', props: { text, isFirstOfReply: true }, viewport: VIEW })
  expect(seen).toEqual(['Here:\n*' + NOTICE + '*\n' + F + 'd2\na -> b\n' + F + '\n'])
})

const D2_FENCE = F + 'd2\n' + D2 + F + '\n'
const NOMNOML_FENCE = F + 'nomnoml\n' + NOMNOML + F + '\n'

for (const surface of ['desktop', 'vscode', 'mobile'] as const) {
  test(surface + ': a reply draws each d2 and nomnoml fence as an Svg between its Markdown, and Mermaid as the notice', { options: ON }, async ($, on) => {
    const { runs } = world(on, { svg: SVG, txt: TXT })
    mock.clock(on)
    const text = 'Intro\n' + D2_FENCE + 'Middle\n' + MERMAID + NOMNOML_FENCE + 'End'
    const ui = await $.ui.mount({ plugin: PLUGIN, surface, component: 'AssistantMessage', props: { text, isFirstOfReply: true }, viewport: VIEW })
    const drawn = await ui.drawn()
    const kinds = (drawn.type === 'Box' ? drawn.children ?? [] : []).map((child) => (typeof child === 'string' ? 'string' : child.type))
    expect(kinds).toEqual(['Markdown', 'Svg', 'Markdown', 'Svg', 'Markdown'])
    const markdown = (await ui.findAll({ type: 'Markdown' })).map((element) => element.props['text'])
    expect(markdown).toEqual(['Intro\n', 'Middle\n*' + NOTICE + '*\n', 'End'])
    const svgs = await ui.findAll({ type: 'Svg' })
    expect(svgs[0]?.props['source']).toBe(SVG)
    expect(svgs[0]?.props['width']).toBe(677)
    expect(String(svgs[1]?.props['source']).startsWith('<svg')).toBe(true)
    expect(svgs[1]?.props['alt']).toBe('nomnoml diagram:\n' + NOMNOML.trimEnd())
    expect(runs).toEqual(['svg'])
  })

  test(surface + ': a broken diagram stays as its fence with why, and a reply with no diagram is the engine\'s', { options: ON }, async ($, on) => {
    world(on, { svg: new Error('err: failed to compile -: -:1:5: unexpected text\n'), txt: TXT })
    mock.clock(on)
    const broken = await $.ui.mount({ plugin: PLUGIN, surface, component: 'AssistantMessage', props: { text: 'See:\n' + D2_FENCE, isFirstOfReply: true } })
    expect((await broken.findAll({ type: 'Markdown' })).map((element) => element.props['text'])).toEqual(['See:\n', D2_FENCE])
    expect((await broken.find({ type: 'Text' }))?.text).toBe('d2 found an error at 1:5: unexpected text')
    const plain = await $.ui.mount({ plugin: PLUGIN, surface, component: 'AssistantMessage', props: { text: 'No diagram here.', isFirstOfReply: true } })
    expect(await plain.keepsBeneath()).toBe(true)
  })

  test(surface + ': a summary row is rewritten, never drawn', { options: ON }, async ($, on) => {
    const seen: string[] = []
    on('ui.render', { component: 'AssistantMessage' }, ($$, e, next) => (seen.push(e.props.text), next(e)))
    const ui = await $.ui.mount({ plugin: PLUGIN, surface, component: 'AssistantMessage', props: { text: MERMAID + D2_FENCE, isFirstOfReply: true, isSummary: true } })
    expect(await ui.keepsBeneath()).toBe(true)
    expect(seen).toEqual(['*' + NOTICE + '*\n' + D2_FENCE])
  })
}

// The redraw request

const REDRAW = 'Your last reply drew a diagram in Mermaid, which is not drawn here. Redraw it as a d2 or nomnoml fenced code block, and do not use Mermaid.'

function prompts(on: On): string[] {
  const submitted: string[] = []
  on('turn.complete', ($$, e) => ({ text: e.answer }))
  on('prompt.submit', ($$, e) => {
    submitted.push(e.origin.kind + ': ' + e.text)
    return { text: e.text }
  })
  return submitted
}

const finish = ($: Engine, answer: string, agentId?: string) =>
  $.turn.complete({ answer, durationMs: 1, isAborted: false, turnId: 't', reason: 'answer', ...(agentId === undefined ? {} : { agentId }) })

test('a reply with Mermaid asks once for a redraw, the reply to that never asks, and a subagent never does', { options: ON }, async ($, on) => {
  const submitted = prompts(on)
  await finish($, 'Here it is:\n' + MERMAID)
  expect(submitted).toEqual(['plugin: ' + REDRAW])
  // The redraw's own reply, Mermaid again, asks no more.
  await finish($, MERMAID)
  expect(submitted.length).toBe(1)
  await finish($, 'Plain answer.')
  await finish($, MERMAID, 'agent-1')
  expect(submitted.length).toBe(1)
  await finish($, '> ' + F + 'mermaid\n> A --> B\n> ' + F + '\n')
  expect(submitted.length).toBe(2)
})

/**
 * A prompt beneath the pack that waits, as Claude Code's queue makes a
 * prompt wait behind one queued before it: it enters when the test moves
 * the clock QUEUED_MS.
 */
const QUEUED_MS = 60_000
function queuedPrompts(on: On): { readonly clock: MockClock; readonly submitted: string[] } {
  const seen = { clock: mock.clock(on, { now: 1_000 }), submitted: [] as string[] }
  on('turn.complete', ($$, e) => ({ text: e.answer }))
  on('prompt.submit', async ($$, e) => {
    seen.submitted.push(e.text)
    await seen.clock.sleep(QUEUED_MS)
    return { text: e.text }
  })
  return seen
}

test('a reply to a prompt queued before the redraw request is not its answer: only the redraw\'s own reply goes unchecked', { options: ON }, async ($, on) => {
  const { clock, submitted } = queuedPrompts(on)
  await finish($, 'Here it is:\n' + MERMAID)
  expect(submitted).toEqual([REDRAW])
  // The replies to two prompts queued first, Mermaid too: the redraw still waits, so no second request.
  await finish($, MERMAID)
  await finish($, MERMAID)
  expect(submitted.length).toBe(1)
  // The redraw enters; its own reply, Mermaid again, asks no more.
  await clock.advance(QUEUED_MS)
  await finish($, MERMAID)
  expect(submitted.length).toBe(1)
  // A later reply asks again.
  await finish($, MERMAID)
  expect(submitted.length).toBe(2)
})

test('the redraw\'s own turn clears the request however it ends, so a later Mermaid reply asks again', { options: ON }, async ($, on) => {
  const submitted = prompts(on)
  await finish($, MERMAID)
  expect(submitted.length).toBe(1)
  await $.turn.complete({ answer: '', durationMs: 1, isAborted: true, turnId: 't', reason: 'aborted' })
  await finish($, MERMAID)
  expect(submitted.length).toBe(2)
})

test('a redraw request that is dropped leaves no reply to skip, and a receipt', { options: ON }, async ($, on) => {
  const submitted: string[] = []
  let drops = 1
  on('turn.complete', ($, e) => ({ text: e.answer }))
  on('prompt.submit', ($, e) => {
    submitted.push(e.text)
    if (drops === 0) return { text: e.text }
    drops -= 1
    return { drop: 'busy' }
  })
  mock.env(on, {})
  on('settings.read', () => ({ value: {} }))
  await finish($, MERMAID)
  await finish($, MERMAID)
  expect(submitted).toEqual([REDRAW, REDRAW])
  expect(await modpack($)).toMatch(/Diagrams +on, fell back: the Mermaid redraw request was dropped: busy/)
})

test('the steer policy still asks for a redraw but refuses no write', { options: { diagrams: true, diagrams_mermaid_policy: 'steer' } }, async ($, on) => {
  const submitted = prompts(on)
  on('tool.call', () => ({ result: 'ran' }))
  expect((await $.tool.call({ tool: 'Write', file_path: '/work/a.md', content: MERMAID })).deny).toBe(undefined)
  expect((await $.tool.call({ tool: 'Write', file_path: '/work/a.mmd', content: 'graph TD' })).deny).toBe(undefined)
  await finish($, MERMAID)
  expect(submitted).toEqual(['plugin: ' + REDRAW])
})

const FLOW = 'graph TD\n  A --> B\n'
const DOC = '# Doc\n\n' + F + 'mermaid\nC --> D\n' + F + '\n'

/** Read beneath the pack: each path's text from `files`, as a text record. */
function reads(on: On, files: Readonly<Record<string, string>>): void {
  on('tool.call', { tool: 'Read' }, ($$, e) => {
    const content = files[e.file_path] ?? ''
    const lines = content.split('\n').length
    return { result: { type: 'text', file: { filePath: e.file_path, content, numLines: lines, startLine: 1, totalLines: lines } } }
  })
}

test('a reply that quotes a Mermaid file or a Markdown file\'s Mermaid read this turn asks no redraw', { options: ON }, async ($, on) => {
  const submitted = prompts(on)
  reads(on, { '/w/flow.mmd': FLOW, '/w/doc.md': DOC })
  await $.tool.call({ tool: 'Read', file_path: '/w/flow.mmd' })
  await finish($, 'The file holds:\n' + MERMAID)
  // A subagent's read counts too, since its report can carry the source, and its turn's end keeps the sources.
  await $.tool.call({ tool: 'Read', file_path: '/w/doc.md', ...{ agentId: 'agent-1' } })
  await finish($, 'Searched.', 'agent-1')
  await finish($, 'The doc holds:\n' + F + 'mermaid\nC --> D\n' + F + '\n')
  expect(submitted).toEqual([])
})

test('an edited quote, a quote a turn after its read, and Mermaid read from another kind of file each ask once for a redraw', { options: ON }, async ($, on) => {
  const submitted = prompts(on)
  reads(on, { '/w/flow.mmd': FLOW, '/w/notes.txt': FLOW })
  await $.tool.call({ tool: 'Read', file_path: '/w/flow.mmd' })
  await finish($, MERMAID.replace('A --> B', 'A --> C'))
  expect(submitted).toEqual(['plugin: ' + REDRAW])
  // The redraw's own reply.
  await finish($, 'Redrawn.')
  await $.tool.call({ tool: 'Read', file_path: '/w/flow.mmd' })
  // The sources last one main-loop turn, however it ends.
  await $.turn.complete({ answer: '', durationMs: 1, isAborted: true, turnId: 't', reason: 'aborted' })
  await finish($, MERMAID)
  expect(submitted.length).toBe(2)
  await finish($, 'Redrawn.')
  await $.tool.call({ tool: 'Read', file_path: '/w/notes.txt' })
  await finish($, MERMAID)
  expect(submitted.length).toBe(3)
})

test('past READ_KEPT characters read in one turn, the oldest go: a quote of them asks for a redraw, and /modpack says why', { options: ON }, async ($, on) => {
  const submitted = prompts(on)
  mock.env(on, {})
  on('settings.read', () => ({ value: {} }))
  reads(on, { '/w/flow.mmd': FLOW, '/w/big.mmd': '%% ' + 'x'.repeat(READ_KEPT) })
  await $.tool.call({ tool: 'Read', file_path: '/w/flow.mmd' })
  await $.tool.call({ tool: 'Read', file_path: '/w/big.mmd' })
  await finish($, MERMAID)
  expect(submitted).toEqual(['plugin: ' + REDRAW])
  expect(await modpack($)).toMatch(/Diagrams +on, fell back: more Mermaid was read in one turn than the 262,144 characters kept, so a reply that quotes the oldest of it is asked for a redraw/)
})

// The Mermaid guard

const HOME = '/home/u'
const EXEMPT = { diagrams: true, diagrams_mermaid_exempt_paths: '~/mermaid-dev, /opt/../srv/mermaid' } as const
const LINKS: Readonly<Record<string, string>> = { '/home/u/mermaid-dev/escape': '/work', '/home/u/via': '/home/u/mermaid-dev' }
const PLACES: ReadonlySet<string> = new Set(['/work', '/work/docs', '/home', '/home/u', '/home/u/mermaid-dev', '/srv', '/srv/mermaid', '/opt', '/work/docs/keep.md', '/work/docs/plain.md', '/work/docs/flow.mmd', '/home/u/mermaid-dev/README.md'])

/** Where a path lands on the fake disk, as realpath reads it, or null for a missing one. */
function land(path: string): string | null {
  let at = ''
  for (const segment of path.split('/')) {
    if (segment === '' || segment === '.') continue
    if (segment === '..') {
      at = at.slice(0, Math.max(0, at.lastIndexOf('/')))
      continue
    }
    const next = at + '/' + segment
    const link = LINKS[next]
    if (link !== undefined) at = link
    else if (PLACES.has(next)) at = next
    else return null
  }
  return at === '' ? '/' : at
}

const KEEP = '# Keep\n\n' + MERMAID + '\n' + F + 'js\nA --> B\n' + F + '\n'
const FILES: Readonly<Record<string, string>> = { '/work/docs/keep.md': KEEP, '/work/docs/plain.md': '# Plain\n', '/home/u/mermaid-dev/README.md': KEEP }

/** The disk, HOME, the session's folder, and the calls that ran beneath the guard. */
function disk(on: On): string[] {
  const ran: string[] = []
  mock.env(on, { HOME })
  on('settings.read', () => ({ value: {} }))
  on('session.cwd', () => ({ value: '/work' }))
  on('fs.stat', ($$, e) => {
    const real = land(e.path)
    if (real === null) return { deny: 'fs.stat ' + e.path + ' failed: ENOENT' }
    return { value: { kind: 'dir', size: 0, mtimeMs: 0, isLink: false, ...(e.resolve ? { realPath: real } : {}) } }
  })
  on('fs.read', ($$, e) => {
    const text = FILES[e.path]
    return text === undefined ? { deny: 'fs.read ' + e.path + ' failed: ENOENT' } : { value: text }
  })
  on('tool.call', ($$, e) => {
    ran.push(e.tool + ' ' + ('file_path' in e ? String(e.file_path) : 'files' in e ? String(e.files) : ''))
    return { result: 'ran' }
  })
  return ran
}

const write = ($: Engine, file_path: string, content: string) => $.tool.call({ tool: 'Write', file_path, content })
const editFile = ($: Engine, file_path: string, old_string: string, new_string: string) => $.tool.call({ tool: 'Edit', file_path, old_string, new_string })

test('block: a Write that adds a Mermaid fence or makes a Mermaid file is refused with the reason; one that keeps a fence runs', { options: EXEMPT }, async ($, on) => {
  const ran = disk(on)
  expect((await write($, '/work/docs/new.md', 'Text\n' + MERMAID)).deny).toBe(ADDS_FENCE)
  expect((await write($, '/work/docs/flow.mmd', 'graph TD')).deny).toBe(MERMAID_FILE)
  expect((await write($, '/work/docs/FLOW.Mermaid', 'graph TD')).deny).toBe(MERMAID_FILE)
  expect((await write($, '/work/docs/keep.md', KEEP.replace('# Keep', '# Kept'))).deny).toBe(undefined)
  expect((await write($, '/work/docs/keep.md', KEEP + MERMAID)).deny).toBe(ADDS_FENCE)
  expect((await write($, '/work/docs/a.md', 'A mermaid is a sea creature.')).deny).toBe(undefined)
  expect(ran).toEqual(['Write /work/docs/keep.md', 'Write /work/docs/a.md'])
})

test('block: an Edit that adds a fence is refused, judged on the file after the edit; one that only changes text runs', { options: EXEMPT }, async ($, on) => {
  const ran = disk(on)
  expect((await editFile($, '/work/docs/keep.md', F + 'js', F + 'mermaid')).deny).toBe(ADDS_FENCE)
  expect((await editFile($, '/work/docs/keep.md', '# Keep', '# Mermaid notes')).deny).toBe(undefined)
  expect((await editFile($, '/work/docs/plain.md', '# Plain', '# Plain\n' + MERMAID)).deny).toBe(ADDS_FENCE)
  // The file cannot be read: old_string and new_string are compared.
  expect((await editFile($, '/work/docs/gone.md', 'x', 'x\n' + MERMAID)).deny).toBe(ADDS_FENCE)
  expect((await editFile($, '/work/docs/flow.mmd', 'A', 'B')).deny).toBe(MERMAID_FILE)
  expect(ran).toEqual(['Edit /work/docs/keep.md'])
})

test('block: exempt paths let Mermaid through once placed, and neither ".." nor a link leads out of them', { options: EXEMPT }, async ($, on) => {
  const ran = disk(on)
  // A new path long enough that the miss's message passes 200 characters still places.
  const deep = '/home/u/mermaid-dev/' + 'nested-folder/'.repeat(16) + 'flow.mmd'
  for (const path of ['/home/u/mermaid-dev/README.md', '/home/u/mermaid-dev/new/dir/flow.mmd', '/home/u/via/flow.mmd', '/srv/mermaid/x.md', '/home/u/mermaid-dev/a/../b.md', deep]) {
    expect([path, (await write($, path, MERMAID)).deny]).toEqual([path, undefined])
  }
  for (const path of ['/home/u/mermaid-dev/../other.md', '/home/u/mermaid-dev/escape/x.md', '/home/u/mermaid-dev/new/../../x.md', '/home/u/mermaid-devx/x.md', '/opt/x.md']) {
    expect([path, (await write($, path, MERMAID)).deny]).toEqual([path, ADDS_FENCE])
  }
  expect(ran.length).toBe(6)
})

test('block: a SendUserFile that would show Mermaid is refused unless attached or exempt', { options: EXEMPT }, async ($, on) => {
  const ran = disk(on)
  const send = (files: string[], display?: 'render' | 'attach') => $.tool.call({ tool: 'SendUserFile', files, status: 'normal', ...(display === undefined ? {} : { display }) })
  expect((await send(['docs/flow.mmd'])).deny).toBe('Refused by Diagrams: docs/flow.mmd would show a Mermaid diagram, which is not drawn here. Send a D2 or nomnoml diagram instead.')
  expect((await send(['/work/docs/plain.md', '/work/docs/keep.md'], 'render')).deny).toMatch(/^Refused by Diagrams: \/work\/docs\/keep\.md would show/)
  expect((await send(['/work/docs/keep.md'], 'attach')).deny).toBe(undefined)
  expect((await send(['/home/u/mermaid-dev/README.md', '/work/docs/plain.md'])).deny).toBe(undefined)
  expect(ran.length).toBe(2)
})

test('block: a guard that fails lets the call run and leaves a receipt', { options: { diagrams: true, diagrams_mermaid_exempt_paths: '~/x' } }, async ($, on) => {
  const ran: string[] = []
  mock.env(on, { HOME })
  on('settings.read', () => ({ value: {} }))
  on('fs.read', () => ({ value: '' }))
  on('tool.call', ($$, e) => (ran.push(e.tool), { result: 'ran' }))
  // Nothing answers $.session.cwd, so the exempt check throws.
  expect((await $.tool.call({ tool: 'Write', file_path: '/work/a.md', content: MERMAID })).deny).toBe(undefined)
  expect(ran).toEqual(['Write'])
  expect(await modpack($)).toMatch(/Diagrams +on, fell back: the Mermaid guard failed, so a call ran unchecked/)
})
