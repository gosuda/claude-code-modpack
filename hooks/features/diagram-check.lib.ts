import * as v from '../vendor/valibot/index.mjs'
import type { CheckResult, Diagnostic, Engine } from '../core/diagram'
import { NARROW_COLUMNS } from './diagrams.lib'

// Pure logic of Diagram check: the check_diagram tool's text and the file
// check's verdict. The wiring is diagram-check.ts.

const ENGINES = ['d2', 'nomnoml'] as const satisfies readonly Engine[]
const LANGUAGE: { readonly [E in Engine]: string } = { d2: 'D2', nomnoml: 'nomnoml' }
const MAX_LISTED = 20

/** What the model reads about check_diagram. */
export const DESCRIPTION: string =
  'Checks a D2 or nomnoml diagram source without drawing it. Answers with each error and warning at line:column, ' +
  'then the number of shapes and edges where the engine gives them, and for a clean D2 diagram the width of its text drawing in columns. Check a diagram before you show it or write it ' +
  'to a file, fix what it reports, and check again. D2 runs the installed d2 with no local files, so it does not ' +
  'follow an import (@file) and checks nothing past one. nomnoml gives the line where its parser stopped, which can ' +
  'be past the mistake. A source over 65,536 characters is not checked.'

/** check_diagram's input, as the model's tool list shows it. */
export const INPUT_SCHEMA: Readonly<Record<string, unknown>> = {
  type: 'object',
  properties: {
    engine: { type: 'string', enum: ENGINES, description: 'The diagram language.' },
    source: { type: 'string', description: 'The whole diagram source, as it would be shown or written.' },
  },
  required: ['engine', 'source'],
  additionalProperties: false,
}

const ENGINE_WANTED = 'engine must be "d2" or "nomnoml"'
const SOURCE_WANTED = 'source must be the diagram source as a string'

// check_diagram's input as the call carries it; the call's own keys beside it are ignored.
// A missing key gets the message a wrong value of it gets.
const CheckInput = v.object({ engine: v.picklist(ENGINES, ENGINE_WANTED), source: v.string(SOURCE_WANTED) }, (issue) =>
  issue.expected === '"engine"' ? ENGINE_WANTED : issue.expected === '"source"' ? SOURCE_WANTED : 'the input must be an object with engine and source',
)

/** check_diagram's input, or why the call is refused. */
export type Input = { readonly kind: 'input'; readonly engine: Engine; readonly source: string } | { readonly kind: 'refused'; readonly reason: string }

/** Reads check_diagram's input from the call, which the model wrote. */
export function readInput(call: unknown): Input {
  const parsed = v.safeParse(CheckInput, call)
  if (!parsed.success) return { kind: 'refused', reason: 'check_diagram: ' + parsed.issues.map((issue) => issue.message).join('; ') }
  return { kind: 'input', engine: parsed.output.engine, source: parsed.output.source }
}

/** The engine a file's extension names, or null for any other file. */
export function engineOf(path: string): Engine | null {
  const lower = path.toLowerCase()
  if (lower.endsWith('.d2')) return 'd2'
  if (lower.endsWith('.nomnoml')) return 'nomnoml'
  return null
}

/** The fields of an Edit call that change the file. */
export type Edit = { readonly old_string: string; readonly new_string: string; readonly replace_all?: boolean | undefined }

/** The file as the call would leave it, or why it is not known. */
export type After = { readonly kind: 'known'; readonly content: string } | { readonly kind: 'unknown'; readonly reason: string }

/**
 * The file as Edit would leave it. `current` is the file's text, or null
 * where it could not be read. An empty old_string creates a missing or
 * blank file. Exact matches only: where Edit itself would refuse the call,
 * or match in a way this does not (it may forgive curly quotes), the
 * outcome is unknown. A replacement is inserted as written, never read as
 * a replace pattern.
 */
export function afterEdit(current: string | null, edit: Edit): After {
  const { old_string: before, new_string: after } = edit
  if (before === '') {
    return current === null || current.trim() === '' ? known(after) : unknown('its old_string is empty and the file is not')
  }
  if (current === null) return unknown('the file could not be read')
  if (before === after) return unknown('its old_string and new_string are the same')
  const parts = current.split(before)
  if (parts.length === 1) return unknown('its old_string is not in the file as written')
  if (edit.replace_all === true) return known(parts.join(after))
  if (parts.length > 2) return unknown('its old_string is in the file more than once')
  return known(parts.join(after))
}

function known(content: string): After {
  return { kind: 'known', content }
}

function unknown(reason: string): After {
  return { kind: 'unknown', reason }
}

// With local files off, d2 0.10.1 reports each import it may not read as
// 'failed to import "<file>": localfile: access denied: local-file access is
// disabled', and compiles nothing past the imports.
const IMPORT_REFUSED = /failed to import|local-file access/

/** The errors the source itself holds, and the imports d2 could not follow. */
function sortErrors(errors: readonly Diagnostic[]): { readonly errors: readonly Diagnostic[]; readonly imports: readonly Diagnostic[] } {
  return {
    errors: errors.filter((error) => !IMPORT_REFUSED.test(error.message)),
    imports: errors.filter((error) => IMPORT_REFUSED.test(error.message)),
  }
}

/** What the file check does with a check's result: let it through, refuse it with the errors, or let it through unchecked. */
export type Verdict =
  | { readonly kind: 'pass' }
  | { readonly kind: 'refuse'; readonly errors: readonly Diagnostic[] }
  | { readonly kind: 'unchecked'; readonly reason: string }

/** Only an error the source holds refuses. A checker that could not run, or stopped at an import, refuses nothing. */
export function verdict(result: CheckResult): Verdict {
  switch (result.kind) {
    case 'unavailable':
      return { kind: 'unchecked', reason: result.reason }
    case 'checked': {
      const { errors, imports } = sortErrors(result.errors)
      if (errors.length > 0) return { kind: 'refuse', errors }
      if (imports.length > 0) return { kind: 'unchecked', reason: 'it imports a file, and the check reads no local files' }
      return { kind: 'pass' }
    }
    default: {
      const unknownResult: never = result
      return unknownResult
    }
  }
}

/**
 * The line on a D2 text drawing's width, which a terminal that shows no
 * pictures draws in place of one, and replaces with the source past NARROW_COLUMNS.
 */
export function widthLine(width: number): string {
  if (width <= NARROW_COLUMNS) return `Text drawing: ${plural(width, 'column')} wide, within the ${NARROW_COLUMNS} a reply column leaves.`
  return (
    `Too wide: the text drawing is ${plural(width, 'column')} wide, over the ${NARROW_COLUMNS} a reply column leaves, so a terminal that shows no pictures shows the source instead. ` +
    'Lay it out top to bottom with at most three shapes side by side, shorten each label line to about 20 characters, or split the diagram, then check again.'
  )
}

/** check_diagram's answer: errors and warnings at line:column, then counts where known, then the text drawing's width where measured. Never a picture. */
export function report(engine: Engine, result: CheckResult, width: number | null = null): string {
  const language = LANGUAGE[engine]
  switch (result.kind) {
    case 'unavailable':
      return `${language}: not checked. ${result.reason}`
    case 'checked': {
      const { errors, imports } = sortErrors(result.errors)
      const head = `${language}: ${plural(errors.length, 'error')}, ${plural(result.warnings.length, 'warning')}.`
      const lines = [head, ...listed('error', errors), ...listed('warning', result.warnings)]
      if (imports.length > 0) {
        lines.push(
          `Not checked past its imports: the check reads no local files, so d2 checked nothing past ${plural(imports.length, 'import')}.`,
          ...listed('import', imports),
        )
      }
      if (result.counts !== undefined) lines.push(`${plural(result.counts.shapes, 'shape')}, ${plural(result.counts.edges, 'edge')}.`)
      if (width !== null) lines.push(widthLine(width))
      return lines.join('\n')
    }
    default: {
      const unknownResult: never = result
      return unknownResult
    }
  }
}

/** The file check's refusal, read by the model as the call's error. */
export function refusal(engine: Engine, tool: string, path: string, errors: readonly Diagnostic[]): string {
  return [
    `Refused by Diagram check: after this ${tool}, ${path} would hold a ${LANGUAGE[engine]} diagram with ${plural(errors.length, 'error')}.`,
    ...listed('error', errors),
    'The whole file is checked as it would be after the call. Fix every error in one call, or check the source with check_diagram first.',
  ].join('\n')
}

function plural(count: number, noun: string): string {
  if (count === 0) return `no ${noun}s`
  return count === 1 ? `1 ${noun}` : `${count} ${noun}s`
}

function listed(kind: string, diagnostics: readonly Diagnostic[]): readonly string[] {
  const lines = diagnostics.slice(0, MAX_LISTED).map(({ line, column, message }) => `${kind} at ${line}:${column}: ${message}`)
  const more = diagnostics.length - MAX_LISTED
  return more > 0 ? [...lines, `and ${more} more`] : lines
}
