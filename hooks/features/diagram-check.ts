import type { EngineInterface, On, ToolCallInput } from 'claude-code'
import { check, render, type Engine } from '../core/diagram'
import { PLUGIN } from '../core/features'
import type { Enabled, FeatureContext } from '../core/install'
import { oneLine } from '../core/receipts'
import { afterEdit, DESCRIPTION, engineOf, INPUT_SCHEMA, readInput, refusal, report, verdict, type After } from './diagram-check.lib'
import { alignWide, textWidth } from './diagrams.lib'
import { holdsPlaceholder } from './secret-masking.lib'

const NAME = 'check_diagram'
// The name the model calls it by (ToolSpec `name`); core's tool.list hook hides it by the same spelling.
const TOOL = `mcp__${PLUGIN}__${NAME}`
const FILE_TOOLS: readonly ['Write', 'Edit'] = ['Write', 'Edit']

type FileCall = Extract<ToolCallInput, { readonly tool: (typeof FILE_TOOLS)[number] }>

/**
 * Serves check_diagram, and with the file check on, refuses a Write or Edit
 * that would leave a .d2 or .nomnoml file with an error in it.
 *
 * Both hooks match a tool by name, so under Code Mode they hear a script's
 * calls too, and a refusal reaches the model as the script's thrown error
 * (docs/spikes.md S1). Only an error the check verified refuses: a checker
 * that cannot run lets the write through and leaves a receipt. d2 runs on
 * this machine with no network fetch (core/diagram.ts), so no text leaves it
 * and `ctx.outbound` has nothing to gate.
 */
export function installDiagramCheck(on: On, settings: Enabled<'diagram_check'>, fellBack: (note: string) => void, ctx: FeatureContext): void {
  on('tool.run', { tool: TOOL }, async ($, e) => {
    const input = readInput(e)
    if (input.kind === 'refused') return { deny: input.reason }
    const { engine, source } = input
    const result = await check($, engine, source)
    if (result.kind === 'unavailable') fellBack(`check_diagram could not check a ${engine} diagram: ${result.reason}`)
    const isClean = result.kind === 'checked' && result.errors.length === 0
    return { result: report(engine, result, isClean ? await drawingWidth($, engine, source, settings.d2Layout) : null) }
  }).catch(($, e, next) => {
    fellBack('check_diagram failed: ' + oneLine(next.error.message ?? next.error.kind))
    return { deny: 'check_diagram could not run. /modpack shows why.' }
  })

  if (!settings.checkWrittenFiles) return

  on('tool.call', { tool: FILE_TOOLS }, async ($, e, next) => {
    const engine = engineOf(e.file_path)
    if (engine === null) return next(e)
    const after = await fileAfter($, e)
    if (after.kind === 'unknown') {
      fellBack(`an ${e.tool} of a ${engine} file went through unchecked: ${after.reason}`)
      return next(e)
    }
    // Secret masking writes the values in place of these names beneath this hook, so the file would not hold what is checked.
    if (holdsPlaceholder(after.content)) {
      fellBack(`a ${e.tool} of a ${engine} file went through unchecked: it holds a masked secret, which the check cannot see`)
      return next(e)
    }
    const outcome = verdict(await check($, engine, after.content))
    switch (outcome.kind) {
      case 'pass':
        return next(e)
      case 'refuse':
        return { deny: refusal(engine, e.tool, e.file_path, outcome.errors) }
      case 'unchecked':
        fellBack(`a ${e.tool} of a ${engine} file went through unchecked: ${outcome.reason}`)
        return next(e)
      default: {
        const unknownOutcome: never = outcome
        return unknownOutcome
      }
    }
  }).catch(($, e, next) => {
    // A check that fails never blocks the write.
    fellBack('a file check failed, so a write went through unchecked: ' + oneLine(next.error.message ?? next.error.kind))
    return next(e)
  })
}

/**
 * The cells the text drawing of a D2 source takes, laid out as Diagrams lays
 * it out, its wide labels on the grid; null for nomnoml, which has none, or
 * when d2 draws none.
 */
async function drawingWidth($: EngineInterface, engine: Engine, source: string, layout: 'dagre' | 'elk'): Promise<number | null> {
  if (engine !== 'd2') return null
  const drawn = await render($, 'd2', source, 'text', { layout })
  return drawn.kind === 'text' ? textWidth(alignWide(drawn.text.trimEnd())) : null
}

/** Registers check_diagram, read-only, with its schema in the prompt. */
export async function startDiagramCheck($: EngineInterface, fellBack: (note: string) => void): Promise<void> {
  const { tool } = await $.tool.register({ name: NAME, description: DESCRIPTION, inputSchema: INPUT_SCHEMA, isDeferred: false, isReadOnly: true })
  if (tool !== TOOL) fellBack(`the tool registered as ${tool}, not ${TOOL}, so no hook serves it and /config cannot hide it`)
}

/** The file as the call would leave it. An Edit reads the file as it is now. */
async function fileAfter($: EngineInterface, e: FileCall): Promise<After> {
  switch (e.tool) {
    case 'Write':
      return { kind: 'known', content: e.content }
    case 'Edit': {
      const current = await $.fs.read(e.file_path).catch(() => null)
      return afterEdit(current, e)
    }
    default: {
      const unknownCall: never = e
      return unknownCall
    }
  }
}
