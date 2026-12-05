import type { EngineInterface, On, PromptComposeSection, ToolCallInput } from 'claude-code'
import type { ConfigPath } from '../core/config'
import { render, type RenderOptions, type RenderResult } from '../core/diagram'
import { PLUGIN } from '../core/features'
import type { Enabled, FeatureContext } from '../core/install'
import { oneLine } from '../core/receipts'
import {
  CELL_PX,
  DEFAULT_VIEWPORT,
  Drawings,
  READ_KEPT,
  absolute,
  addsMermaid,
  alignWide,
  countMermaid,
  drawnEngine,
  editedText,
  exemptRoot,
  fitsWidth,
  hasUnquotedMermaid,
  isInside,
  isMarkdownFile,
  isMermaidFile,
  keepRead,
  lexicalJoin,
  mermaidRead,
  pictureBox,
  pictureColumns,
  splitReply,
  steerText,
  svgSize,
  withoutMermaid,
  type Box,
  type DrawnEngine,
  type Viewport,
} from './diagrams.lib'

const NOTICE = 'Mermaid diagram not drawn (cc-modpack Diagrams draws D2 and nomnoml).'
const NOTICE_LINE = '*' + NOTICE + '*'
// Above the source of a fence whose text drawing is wider than the pane, in place of a picture.
const TOO_WIDE = 'Too wide to draw here.'
const REDRAW = 'Your last reply drew a diagram in Mermaid, which is not drawn here. Redraw it as a d2 or nomnoml fenced code block, and do not use Mermaid.'
const ADDS_FENCE = 'Refused by Diagrams: this adds a Mermaid diagram (a mermaid code fence), which is not drawn here. Draw it in a d2 or nomnoml fence instead.'
const MERMAID_FILE = 'Refused by Diagrams: this writes a Mermaid file (.mmd or .mermaid). Write the diagram as D2 (.d2) or nomnoml (.nomnoml) instead.'
const READ_CUT = 'more Mermaid was read in one turn than the ' + READ_KEPT.toLocaleString('en-US') + ' characters kept, so a reply that quotes the oldest of it is asked for a redraw'
// How long a render hook waits for a d2 run before it answers with the source; the drawing follows when it lands.
const DEADLINE_MS = 300
// The terminal's drawings hold a PNG of up to 2 MiB each.
const PICTURES_KEPT = 16
const DRAWINGS_KEPT = 32
const GUARDED = ['Write', 'Edit', 'SendUserFile'] as const

/** D2's text drawing of a fence, or the source with why. */
type TextDrawing = { readonly kind: 'text'; readonly text: string } | Source

/** What the terminal draws for a fence: the picture with its alt, D2's text drawing, or the source with why. */
type TerminalDrawing = { readonly kind: 'picture'; readonly png: string; readonly box: Box; readonly alt: string } | TextDrawing

/** What a desktop, VS Code or phone draws for a fence: the SVG, or the source with why. */
type VectorDrawing = { readonly kind: 'svg'; readonly svg: string; readonly width: number | null } | Source

/**
 * Where the one redraw request stands: none; asked, waiting to enter behind
 * any prompt queued before it; or entered, so the main loop's next turn to
 * end is the one that answers it. Only that turn clears it, so a reply to a
 * prompt queued before the request never passes for the redraw's answer.
 * Seen live in Claude Code 2.1.337: a redraw asked while a prompt waited
 * entered only after that prompt's turn. A request the engine neither
 * enters nor drops stays asked, and no later reply asks again in this load.
 */
type Redraw = 'none' | 'asked' | 'entered'

/** `why` is null where the source is all there is to say. */
type Source = { readonly kind: 'source'; readonly why: string | null }

type Guarded = Extract<ToolCallInput, { readonly tool: (typeof GUARDED)[number] }>

/**
 * Draws d2 and nomnoml fences in place and keeps Mermaid out of view.
 *
 * - Steer: a system prompt section, fixed for the load, asks for D2 or
 *   nomnoml and never Mermaid. `isCheckOn` says whether Diagram check's tool
 *   is there to name; register.ts reads it from the parsed config.
 * - Render: the terminal's CodeBlock draws a closed fence as an Image whose
 *   alt is d2's text drawing or the source, which the terminal shows
 *   where it cannot show pictures. Other surfaces get the reply drawn with an
 *   Svg per fence. A drawing that fails shows the source and why.
 * - Time: no answer waits for a PNG. The terminal answers with D2's text
 *   drawing, or the source, and a redraw brings the picture once it lands.
 *   A d2 run is waited for DEADLINE_MS at most. Work in this thread is not
 *   cut short: a nomnoml layout (20-70 ms for 20 nodes, about 1.5 s at the
 *   200-part cap of core/diagram.ts) can hold an answer past the deadline.
 * - Guard: every surface draws a Mermaid fence as a one-line notice, and a
 *   finished reply that holds one asks once for a redraw (Redraw), unless
 *   the fence quotes a Mermaid source Claude read this turn. Under the block
 *   policy, a Write or Edit that adds one, or a SendUserFile that shows one,
 *   is refused outside the exempt paths.
 *
 * The texts sent to the model are the pack's own fixed words, never the
 * person's, so they need no outbound gate.
 */
export function installDiagrams(
  on: On,
  settings: Enabled<'diagrams'>,
  fellBack: (note: string) => void,
  ctx: FeatureContext,
  isCheckOn: boolean,
): void {
  const section: PromptComposeSection = { id: PLUGIN + ':diagrams', text: steerText(settings.engine, settings.mermaidPolicy, isCheckOn), scope: 'session' }
  const style: RenderOptions = { layout: settings.d2Layout, theme: settings.d2Theme }
  const failed = (error: unknown): Source => ({ kind: 'source', why: 'the drawing failed: ' + oneLine(error) })
  const texts = new Drawings<TextDrawing>(DRAWINGS_KEPT, failed)
  const pictures = new Drawings<TerminalDrawing>(PICTURES_KEPT, failed)
  const vectors = new Drawings<VectorDrawing>(DRAWINGS_KEPT, failed)
  let redraw: Redraw = 'none'
  // The Mermaid sources read during the main loop's turn (keepRead), which its reply may quote.
  let read = ''

  on('prompt.compose', { model: /^/ }, async ($, e, next) => {
    const composed = await next(e)
    return { sections: [...composed.sections, section] }
  })

  // The terminal: a fence in a reply, as it streams and once it closes.
  on('ui.render', { component: 'CodeBlock', props: { language: ['d2', 'nomnoml', 'mermaid'] } }, async ($, e, next) => {
    if (e.surface !== 'terminal') return next(e)
    const { Box, Image, Text } = $.ui.resolve(e)
    // Held back from its first line, so no Mermaid source shows as it streams.
    if (e.props.language === 'mermaid') return Text({ dimColor: true, children: NOTICE })
    const engine = drawnEngine(e.props.language)
    if (engine === null || !e.props.isClosed) return next(e)
    const viewport: Viewport = e.viewport ?? DEFAULT_VIEWPORT
    const { source } = e.props
    const redraw = () => $.ui.invalidate('ui.render')
    const textKey = JSON.stringify([engine, style.layout, style.theme, source])
    const pictureKey = JSON.stringify([engine, style.layout, style.theme, viewport.columns, viewport.rows, source])
    const tree = async (drawing: TerminalDrawing | undefined) => {
      switch (drawing?.kind) {
        case undefined:
          return next(e)
        case 'picture':
          return Image({ source: { png: drawing.png }, columns: drawing.box.columns, rows: drawing.box.rows, alt: drawing.alt })
        case 'text':
          return Text({ wrap: 'truncate-end', children: drawing.text })
        case 'source':
          return drawing.why === null ? next(e) : Box({ flexDirection: 'column', children: [await next(e), Text({ dimColor: true, children: drawing.why })] })
        default: {
          const unknown: never = drawing
          return unknown
        }
      }
    }
    const kept = pictures.kept(pictureKey)
    if (kept !== undefined) return tree(kept)
    // The answer first: d2's text drawing when it lands in time and fits, else the source.
    const interim = await settle($, texts, textKey, () => drawText($, engine, source, style, fellBack))
    const answer =
      interim?.kind === 'text' && !fitsWidth(interim.text, viewport)
        ? Box({ flexDirection: 'column', children: [Text({ dimColor: true, children: TOO_WIDE }), await next(e)] })
        : await tree(interim)
    // Then the picture, which a redraw brings once it lands.
    const text = () => texts.when(textKey, () => drawText($, engine, source, style, fellBack), redraw)
    pictures.take(pictureKey, () => drawForTerminal($, engine, source, style, viewport, text, fellBack), redraw)
    const landed = pictures.late(pictureKey)
    return landed === undefined || landed.kind === 'source' ? answer : tree(landed)
  }).catch(($, e, next) => {
    fellBack('a fence could not be drawn, so it shows as written: ' + oneLine(next.error.message ?? next.error.kind))
    if (e.surface !== 'terminal' || e.props.language !== 'mermaid') return next(e)
    return $.ui.resolve(e).Text({ dimColor: true, children: NOTICE })
  })

  // Every surface: Mermaid becomes the notice line. Off the terminal, which
  // has no Svg, each closed top-level d2 or nomnoml fence is drawn as one.
  on('ui.render', { component: 'AssistantMessage' }, async ($, e, next) => {
    const text = withoutMermaid(e.props.text, NOTICE_LINE)
    const plain = text === e.props.text ? e : { ...e, props: { ...e.props, text } }
    if (e.surface === 'terminal' || e.props.isSummary === true) return next(plain)
    const segments = splitReply(text)
    if (!segments.some((segment) => segment.kind === 'diagram')) return next(plain)
    const { Box, Markdown, Svg, Text } = $.ui.resolve(e)
    const parts = await Promise.all(
      segments.map(async (segment) => {
        if (segment.kind === 'text') return segment.text.trim() === '' ? [] : [Markdown({ text: segment.text })]
        const { engine, source } = segment
        const key = JSON.stringify([engine, style.layout, style.theme, source])
        const drawing = await settle($, vectors, key, () => drawVector($, engine, source, style, fellBack))
        if (drawing?.kind === 'svg') {
          const alt = engine + ' diagram:\n' + source
          return [drawing.width === null ? Svg({ source: drawing.svg, alt }) : Svg({ source: drawing.svg, alt, width: drawing.width })]
        }
        const fence = Markdown({ text: segment.text })
        return drawing === undefined || drawing.why === null ? [fence] : [fence, Text({ dimColor: true, children: drawing.why })]
      }),
    )
    return Box({ flexDirection: 'column', children: parts.flat() })
  }).catch(($, e, next) => {
    fellBack('a reply could not be drawn, so its diagrams show as written: ' + oneLine(next.error.message ?? next.error.kind))
    return next({ ...e, props: { ...e.props, text: withoutMermaid(e.props.text, NOTICE_LINE) } })
  })

  // A Read of a Mermaid or Markdown file, a script's file().text() and a subagent's among them: a source a reply may quote this turn.
  on('tool.call', { tool: 'Read' }, async ($, e, next) => {
    const result = await next(e)
    // A refusal or an error carries no text record, so it adds nothing.
    const kept = keepRead(read, mermaidRead(e.file_path, result.result))
    if (kept.isCut) fellBack(READ_CUT)
    read = kept.text
    return result
  }).catch(($, e, next) => {
    fellBack('a read was not kept, so a reply that quotes it is asked for a redraw: ' + oneLine(next.error.message ?? next.error.kind))
    return next(e)
  })

  // A main-loop reply that holds Mermaid, other than a quote of a source read this turn, asks once for a redraw. Every ending is heard, so the redraw's own turn clears it however it ends.
  on('turn.complete', { reason: ['answer', 'aborted', 'refusal', 'error'] }, ($, e, next) => {
    if (e.agentId !== undefined) return next(e)
    const quotable = read
    read = ''
    switch (redraw) {
      case 'entered':
        // The redraw's own turn: its reply never asks again.
        redraw = 'none'
        break
      case 'asked':
        // A prompt queued before the request: this reply is not the redraw's.
        break
      case 'none':
        if (e.reason === 'answer' && hasUnquotedMermaid(e.answer, quotable)) {
          redraw = 'asked'
          askRedraw($, fellBack, (hasEntered) => {
            redraw = hasEntered ? 'entered' : 'none'
          })
        }
        break
      default: {
        const unknown: never = redraw
        return unknown
      }
    }
    return next(e)
  }).catch(($, e, next) => {
    fellBack('a reply could not be checked for Mermaid: ' + oneLine(next.error.message ?? next.error.kind))
    return next(e)
  })

  if (settings.mermaidPolicy === 'block') {
    on('tool.call', { tool: GUARDED }, async ($, e, next) => {
      const reason = await refusal($, e, settings.mermaidExemptPaths, fellBack)
      return reason === null ? next(e) : { deny: reason }
    }).catch(($, e, next) => {
      // A guard failure never blocks: the call runs.
      fellBack('the Mermaid guard failed, so a call ran unchecked: ' + oneLine(next.error.message ?? next.error.kind))
      return next(e)
    })
  }
}

// Drawing

/**
 * The kept or a new drawing for `key`, waited for DEADLINE_MS at most;
 * undefined when it is still under way, and a redraw follows when it lands.
 * The wait ends early only at a host call: work in this thread runs on.
 */
async function settle<V>($: EngineInterface, cache: Drawings<V>, key: string, draw: () => Promise<V>): Promise<V | undefined> {
  const taken = cache.take(key, draw, () => $.ui.invalidate('ui.render'))
  if (taken.kind === 'ready') return taken.value
  const stop = new AbortController()
  // A clock that refuses the wait counts as the deadline: the source shows now.
  const deadline = $.clock.sleep(DEADLINE_MS, { signal: stop.signal }).then(
    () => undefined,
    () => undefined,
  )
  try {
    return (await Promise.race([taken.drawing, deadline])) ?? cache.late(key)
  } finally {
    stop.abort()
  }
}

/**
 * d2's text drawing of the fence, or the source. A d2 fence with none shows
 * why under its source. A nomnoml fence with none shows as written, with a
 * receipt and no line under it: its picture needs no d2, and the picture's
 * drawer is the one to tell a mistake in its source.
 */
async function drawText($: EngineInterface, engine: DrawnEngine, source: string, style: RenderOptions, fellBack: (note: string) => void): Promise<TextDrawing> {
  const drawn = await render($, engine, source, 'text', style)
  if (drawn.kind === 'text') return { kind: 'text', text: alignWide(drawn.text.trimEnd()) }
  if (engine === 'd2') return sourceFor(engine, drawn, fellBack)
  if (drawn.kind === 'unavailable') fellBack('nomnoml text drawing unavailable: ' + drawn.reason)
  return { kind: 'source', why: null }
}

/** The picture, sized by the SVG's own width, with d2's text drawing or the source as its alt; else the text drawing, else the source. */
async function drawForTerminal(
  $: EngineInterface,
  engine: DrawnEngine,
  source: string,
  style: RenderOptions,
  viewport: Viewport,
  text: () => Promise<TextDrawing>,
  fellBack: (note: string) => void,
): Promise<TerminalDrawing> {
  // A host call first, so the layout and raster below run after the answer of the ask that started this.
  await $.clock.now().catch(() => 0)
  const [vector, drawn] = await Promise.all([render($, engine, source, 'svg', style), text()])
  // A text drawing wider than the viewport would wrap into noise: the source stands in for it, under a line that says so.
  const textDrawing: TerminalDrawing | null = drawn?.kind === 'text' && fitsWidth(drawn.text, viewport) ? drawn : null
  const sourceAlt = drawn?.kind === 'text' && textDrawing === null ? TOO_WIDE + '\n' + source : source
  if (vector.kind !== 'svg') {
    const missing = sourceFor(engine, vector, fellBack)
    return vector.kind === 'unavailable' && textDrawing !== null ? textDrawing : missing
  }
  const columns = pictureColumns(svgSize(vector.svg), viewport)
  const picture = await render($, engine, source, 'png', { ...style, width: columns * CELL_PX })
  if (picture.kind === 'png') {
    const box = pictureBox({ width: picture.width, height: picture.height }, columns, viewport)
    return { kind: 'picture', png: picture.png, box, alt: textDrawing?.kind === 'text' ? textDrawing.text : sourceAlt }
  }
  const missing = sourceFor(engine, picture, fellBack)
  return textDrawing ?? missing
}

async function drawVector($: EngineInterface, engine: DrawnEngine, source: string, style: RenderOptions, fellBack: (note: string) => void): Promise<VectorDrawing> {
  const vector = await render($, engine, source, 'svg', style)
  if (vector.kind !== 'svg') return sourceFor(engine, vector, fellBack)
  return { kind: 'svg', svg: vector.svg, width: svgSize(vector.svg)?.width ?? null }
}

/** The source, with why it was not drawn. A drawer that cannot run leaves a receipt; a mistake in the source does not. */
function sourceFor(engine: DrawnEngine, result: RenderResult, fellBack: (note: string) => void): Source {
  switch (result.kind) {
    case 'invalid': {
      const [first] = result.errors
      const more = result.errors.length > 1 ? ` (and ${result.errors.length - 1} more)` : ''
      return { kind: 'source', why: first === undefined ? null : `${engine} found an error at ${first.line}:${first.column}: ${first.message}${more}` }
    }
    case 'unavailable':
      fellBack(`${engine} drawing unavailable: ${result.reason}`)
      return { kind: 'source', why: `${engine} could not draw it: ${result.reason}` }
    case 'svg':
    case 'png':
    case 'text':
      return { kind: 'source', why: null }
    default: {
      const unknown: never = result
      return unknown
    }
  }
}

/**
 * Submits the redraw request, unawaited: it waits behind the turn this hook
 * ends and any prompt queued before it. `settled` hears true once it enters,
 * as $.prompt.submit resolves, and false when it is dropped or fails, which
 * leaves a receipt.
 */
function askRedraw($: EngineInterface, fellBack: (note: string) => void, settled: (hasEntered: boolean) => void): void {
  $.prompt.submit({ text: REDRAW, wait: false }).then(
    (entered) => {
      settled(entered.drop === undefined)
      if (entered.drop !== undefined) fellBack('the Mermaid redraw request was dropped: ' + oneLine(entered.drop))
    },
    (error: unknown) => {
      settled(false)
      fellBack('the Mermaid redraw request failed: ' + oneLine(error))
    },
  )
}

// The Mermaid guard

/** Why the call is refused, or null to let it run. */
async function refusal($: EngineInterface, e: Guarded, exempt: readonly ConfigPath[], fellBack: (note: string) => void): Promise<string | null> {
  switch (e.tool) {
    case 'Write': {
      const why = isMermaidFile(e.file_path) ? MERMAID_FILE : await addsFence($, e.file_path, e.content, null)
      return why !== null && !(await isExempt($, e.file_path, exempt, fellBack)) ? why : null
    }
    case 'Edit': {
      const edit = { old: e.old_string, all: e.replace_all === true }
      const why = isMermaidFile(e.file_path) ? MERMAID_FILE : await addsFence($, e.file_path, e.new_string, edit)
      return why !== null && !(await isExempt($, e.file_path, exempt, fellBack)) ? why : null
    }
    case 'SendUserFile': {
      // An attached file shows as a download card, never drawn.
      if (e.display === 'attach') return null
      const cwd = await $.session.cwd()
      for (const file of e.files) {
        const path = absolute(file, cwd)
        const shows = isMermaidFile(path) || (isMarkdownFile(path) && countMermaid((await readText($, path)) ?? '') > 0)
        if (shows && !(await isExempt($, path, exempt, fellBack))) {
          return `Refused by Diagrams: ${file} would show a Mermaid diagram, which is not drawn here. Send a D2 or nomnoml diagram instead.`
        }
      }
      return null
    }
    default: {
      const unknown: never = e
      return unknown
    }
  }
}

/**
 * ADDS_FENCE when the call leaves the file holding more Mermaid fences than
 * before. A Write compares the file with `content`. An Edit compares the file
 * before and after the edit, or old_string with new_string when the file
 * cannot be read or does not hold old_string. Text that never spells
 * "mermaid" adds none and reads nothing.
 */
async function addsFence($: EngineInterface, path: string, text: string, edit: { readonly old: string; readonly all: boolean } | null): Promise<string | null> {
  if (!/mermaid/i.test(text)) return null
  const file = await readText($, path)
  if (edit === null) return addsMermaid(file ?? '', text) ? ADDS_FENCE : null
  const after = file === null ? null : editedText(file, edit.old, text, edit.all)
  const adds = file === null || after === null ? addsMermaid(edit.old, text) : addsMermaid(file, after)
  return adds ? ADDS_FENCE : null
}

async function readText($: EngineInterface, path: string): Promise<string | null> {
  try {
    return await $.fs.read(path)
  } catch {
    return null
  }
}

/**
 * Whether `path` lies under an exempt path. Both are placed first: every
 * link followed and every ".." folded, so neither a link nor ".." leads out.
 * A path that cannot be placed is not exempt.
 */
async function isExempt($: EngineInterface, path: string, exempt: readonly ConfigPath[], fellBack: (note: string) => void): Promise<boolean> {
  if (exempt.length === 0) return false
  const cwd = await $.session.cwd()
  const target = await placed($, absolute(path, cwd))
  if (target === undefined) return false
  const home = await $.env.get('HOME')
  for (const entry of exempt) {
    const root = exemptRoot(entry, home, cwd)
    if (root === null) {
      fellBack('HOME is not set, so exempt paths under ~/ exempt nothing')
      continue
    }
    const placedRoot = await placed($, root)
    if (placedRoot !== undefined && isInside(target, placedRoot)) return true
  }
  return false
}

/**
 * Where an absolute path lands: its longest part that exists, with every link
 * followed, then the rest by spelling, as a write that makes the missing
 * folders would go. Undefined when a part exists but cannot be resolved (a
 * dangling link, a refused look) or the look fails otherwise.
 */
async function placed($: EngineInterface, path: string): Promise<string | undefined> {
  const segments = path.split('/').filter((segment) => segment !== '')
  for (let cut = segments.length; cut >= 0; cut -= 1) {
    try {
      const { realPath } = await $.fs.stat('/' + segments.slice(0, cut).join('/'), { resolve: true })
      return realPath === undefined ? undefined : lexicalJoin(realPath, segments.slice(cut))
    } catch (error) {
      // The raw message: oneLine cuts a long one, and a long path makes one.
      if (!/ENOENT\s*$/.test(error instanceof Error ? error.message : String(error))) return undefined
    }
  }
  return undefined
}
