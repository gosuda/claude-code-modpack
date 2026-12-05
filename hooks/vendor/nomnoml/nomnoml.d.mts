// Types for the parts of nomnoml.mjs the pack uses, written for this pack.

export declare const version: string

/** Lays the source out and draws it as an SVG document. Throws ParseError on a bad source. */
export declare function renderSvg(source: string): string

/** Parses the source into its tree of parts. Throws ParseError on a bad source. */
export declare function parse(source: string): { readonly root: Part }

export declare class ParseError extends Error {
  /** 1-based: the line where the parser stopped, which can be past the mistake. */
  readonly line: number
  /** Unreliable (docs/spikes.md S11). */
  readonly column: number
}

/** One compartment: its shapes and the edges between them. */
export type Part = { readonly nodes: readonly Node[]; readonly assocs: readonly unknown[] }

/** One shape and its compartments. */
export type Node = { readonly parts: readonly Part[] }
