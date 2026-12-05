import type { FeatureId } from './features'

/**
 * How a switched-on feature stands in this load of the module. A load starts
 * every feature as running with no note and no fallback; a reload starts afresh.
 * `note` is the feature's own line for its /modpack row.
 */
export type Standing =
  | { readonly kind: 'running'; readonly note: string | null; readonly fallbacks: readonly string[]; readonly dropped: number }
  | { readonly kind: 'not-built' }
  | { readonly kind: 'failed'; readonly reason: string }

const RUNNING: Standing = { kind: 'running', note: null, fallbacks: [], dropped: 0 }
const MAX_FALLBACKS = 8
const MAX_LENGTH = 200

/** An error or a note as one line of at most 200 characters, for /modpack. */
export function oneLine(value: unknown): string {
  const text = (value instanceof Error ? value.message : String(value)).replace(/\s+/g, ' ').trim()
  return text.length > MAX_LENGTH ? text.slice(0, MAX_LENGTH - 1) + '…' : text
}

/** How each feature stands, its note and what it fell back on, read by /modpack. */
export class Receipts {
  readonly #standing = new Map<FeatureId, Standing>()

  notBuilt(id: FeatureId): void {
    this.#standing.set(id, { kind: 'not-built' })
  }

  failed(id: FeatureId, error: unknown): void {
    this.#standing.set(id, { kind: 'failed', reason: oneLine(error) })
  }

  /** Sets a running feature's line in /modpack, after "on:"; a later note replaces it. */
  note(id: FeatureId, text: string): void {
    const standing = this.standing(id)
    if (standing.kind === 'running') this.#standing.set(id, { ...standing, note: oneLine(text) })
  }

  /** Keeps the first eight distinct notes and counts each later call, since a fallback can fire on every call. */
  fellBack(id: FeatureId, note: string): void {
    const standing = this.standing(id)
    if (standing.kind !== 'running') return
    const line = oneLine(note)
    if (standing.fallbacks.includes(line)) return
    this.#standing.set(
      id,
      standing.fallbacks.length < MAX_FALLBACKS
        ? { ...standing, fallbacks: [...standing.fallbacks, line] }
        : { ...standing, dropped: standing.dropped + 1 },
    )
  }

  standing(id: FeatureId): Standing {
    return this.#standing.get(id) ?? RUNNING
  }
}
