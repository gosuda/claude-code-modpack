import type { Directive, Part } from '../vendor/nomnoml/nomnoml.mjs'

// Writes a nomnoml tree as D2, for d2 to draw as text: nomnoml has no text
// drawing of its own. What a text drawing can show is kept: each shape with
// its name, its lines of text, its nested shapes, and each edge with its
// arrowheads and labels. What it cannot show is dropped: colours, dashes, and
// the difference between an arrowhead, a triangle and a diamond.

// The nomnoml types that d2 0.10.1 draws in text as a shape of their own. Any other type is a box:
// d2 draws a circle and an oval as a box with a mark, and a text shape as an empty box.
// A note stays a box as well: d2 draws a page two cells wider than it lays it out, over the shape beside it.
const SHAPES: Readonly<Record<string, string>> = { actor: 'person', database: 'cylinder', package: 'package', choice: 'diamond' }

/** A D2 double-quoted string. "$" is escaped too, since D2 reads "${name}" in one as a substitution. */
function quote(text: string): string {
  return '"' + text.replace(/\\/g, '\\\\').replace(/"/g, '\\"').replace(/\$/g, '\\$').replace(/\n/g, '\\n') + '"'
}

/**
 * The D2 source of a nomnoml tree. Every shape gets a key of the pack's own
 * (n1, n2, …), so no text of the source is read as D2: names, lines and labels
 * are quoted strings.
 *
 * - A shape with lines of text below its name is a D2 sql-table, a row a line:
 *   d2 0.10.1 draws a class with a "+" before every line, and lets a label of
 *   several lines run over its box. A table of one row gets an empty second
 *   row, since d2 draws a one-row table with no row at all.
 * - A shape with shapes inside is a D2 container, and each of its lines of
 *   text is a box inside it: d2 draws a table in a container over the
 *   container's name.
 * - A hidden shape and a hidden edge ("-/-") are left out, with the edges of
 *   the hidden shape.
 */
export function nomnomlToD2(root: Part, directives: readonly Directive[]): string {
  const isRight = directives.some((directive) => directive.key === 'direction' && directive.value.trim() === 'right')
  const out: string[] = ['direction: ' + (isRight ? 'right' : 'down')]
  let count = 0
  const key = (): string => {
    count += 1
    return 'n' + count
  }
  const table = (indent: string, rows: readonly string[]): string[] =>
    ['shape: sql-table', ...rows.map((row) => quote(row) + ': ""'), ...(rows.length === 1 ? ['" ": ""'] : [])].map((line) => indent + line)

  const write = (part: Part, indent: string): void => {
    const keys = new Map<string, string>()
    for (const node of part.nodes) {
      if (node.type === 'hidden') continue
      const own = key()
      keys.set(node.id, own)
      const [name, ...more] = node.parts[0]?.lines ?? []
      const shape = SHAPES[node.type]
      // The first line is the name; the lines after it, and the lines of the other compartments, are rows.
      const label = quote(name ?? '')
      const rows = [...more, ...node.parts.slice(1).flatMap((inner) => inner.lines)].filter((row) => row.trim() !== '')
      const nested = node.parts.slice(1).filter((inner) => inner.nodes.length > 0)
      if (nested.length > 0) {
        out.push(indent + own + ': ' + label + ' {')
        for (const row of rows) out.push(indent + '  ' + key() + ': ' + quote(row))
        for (const inner of nested) write(inner, indent + '  ')
        out.push(indent + '}')
      } else if (rows.length > 0) {
        out.push(indent + own + ': ' + label + ' {', ...table(indent + '  ', rows), indent + '}')
      } else {
        out.push(indent + own + ': ' + label + (shape === undefined ? '' : ' {shape: ' + shape + '}'))
      }
    }
    for (const assoc of part.assocs) {
      const from = keys.get(assoc.start)
      const to = keys.get(assoc.end)
      if (from === undefined || to === undefined || assoc.type.includes('/')) continue
      const isLeft = assoc.type.startsWith('<')
      const isRightward = assoc.type.endsWith('>')
      const arrow = isLeft && isRightward ? '<->' : isRightward ? '->' : isLeft ? '<-' : '--'
      const label = [assoc.startLabel.text, assoc.endLabel.text]
        .map((text) => text.trim())
        .filter((text) => text !== '')
        .join(' … ')
      out.push(indent + from + ' ' + arrow + ' ' + to + (label === '' ? '' : ': ' + quote(label)))
    }
  }
  write(root, '')
  return out.join('\n') + '\n'
}
