// Types for the parts of nomnoml.mjs the pack uses, written for this pack.

export declare const version: string

/** Lays the source out and draws it as an SVG document. Throws ParseError on a bad source. */
export declare function renderSvg(source: string): string

/** Parses the source into its tree of parts and its "#key: value" directives. Throws ParseError on a bad source. */
export declare function parse(source: string): { readonly root: Part; readonly directives: readonly Directive[] }

/** One "#key: value" line, such as "#direction: right". */
export type Directive = { readonly key: string; readonly value: string }

export declare class ParseError extends Error {
  /** 1-based: the line where the parser stopped, which can be past the mistake. */
  readonly line: number
  /** Unreliable (docs/spikes.md S11). */
  readonly column: number
}

/** One compartment: its lines of text, or its shapes and the edges between them. */
export type Part = { readonly nodes: readonly Node[]; readonly assocs: readonly Association[]; readonly lines: readonly string[] }

/** One shape and its compartments, the first of which holds its name. type: "class" where the source names none, else "database", "actor", "note" and so on. */
export type Node = { readonly id: string; readonly type: string; readonly parts: readonly Part[] }

/** One edge between two shapes of a compartment, named by their ids. type: the arrow as written, such as "->", "<:-", "--" or "-/-". */
export type Association = {
  readonly type: string
  readonly start: string
  readonly end: string
  readonly startLabel: { readonly text: string }
  readonly endLabel: { readonly text: string }
}
