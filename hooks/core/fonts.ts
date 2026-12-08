import type { EngineInterface } from 'claude-code'
import { BUNDLED_KR, FC_FORMAT, MIXED, charsetPattern, rankFonts, scriptsBeyond, type Listed } from './fonts.lib'
import { oneLine } from './receipts'

// Finds the fonts a picture needs beyond the bundled Noto Sans, which holds
// Latin, Greek and Cyrillic alone: without one, resvg draws a Korean, Thai or
// Arabic label, an arrow, a check mark or an emoji as an empty box. For each
// script of the text, and for its symbols and its emoji, in this order:
// 1. a font of the system's that fontconfig says holds the characters
//    (fc-list, 2 s at most; its answer is a list of paths, never run);
// 2. a font at a path where macOS, Windows or a Linux distribution keeps one
//    for the script, for symbols or for emoji (fonts.lib.ts);
// 3. for Hangul, kana and Han, the bundled Noto Sans KR.
// The text is the model's, and only its characters' code points reach
// fc-list. A font file is read as bytes, 32 MiB at most, and handed to resvg,
// which reads its tables in WebAssembly.

/** The parts of `$` the finder uses. The engine's `$` is one. */
export type FontHost = {
  readonly process: Pick<EngineInterface['process'], 'run'>
  readonly fs: {
    readonly read: (path: string, options: { readonly as: 'bytes'; readonly offset?: number; readonly length?: number }) => Promise<{ readonly base64: string }>
    readonly stat: (path: string) => Promise<{ readonly kind: 'file' | 'dir' | 'other'; readonly size: number }>
  }
  readonly plugin: Pick<EngineInterface['plugin'], 'root'>
}

// $.fs.read answers 4 MiB at most, as base64: 3 MiB of bytes is 4 MiB of text.
const CHUNK = 3 * 1024 * 1024
const MAX_FONT_BYTES = 32 * 1024 * 1024
const MAX_FONTS = 8
// Noto Sans CJK is 19 MB, so the fonts kept for the next picture are few.
const FONTS_KEPT = 3
const ANSWERS_KEPT = 64
const FC_TIMEOUT_MS = 2_000
// How many of fontconfig's fonts are tried, best first, before the known paths.
const FC_TRIED = 3
// How many characters are asked for one at a time where no font holds them all.
const CHARS_ALONE = 8

/** What a load remembers between pictures: the fonts read, the paths that hold none, fontconfig's answers, and whether fontconfig is there to ask. */
export type FontMemory = {
  readonly kept: Map<string, Uint8Array>
  readonly missing: Set<string>
  readonly answers: Map<string, readonly Listed[]>
  hasFontconfig: boolean
}

export function fontMemory(): FontMemory {
  return { kept: new Map(), missing: new Set(), answers: new Map(), hasFontconfig: true }
}

/**
 * The fonts for what in `text` the bundled Noto Sans lacks: its other
 * scripts, its symbols and its emoji, eight fonts at most. Empty where the
 * text needs none or the system has none. Never rejects: a character with no
 * font is drawn as a box, as before.
 */
export async function findFonts($: FontHost, memory: FontMemory, text: string): Promise<readonly Uint8Array[]> {
  // By path, in the order taken.
  const taken = new Map<string, Uint8Array>()
  try {
    for (const { script, chars } of scriptsBeyond(text)) {
      if (taken.size >= MAX_FONTS) break
      // A system font taken for an earlier script that is on this script's list serves it too, with no
      // question to fontconfig: Noto Sans CJK, taken for Hangul, draws Han and kana. The bundled font is
      // the last resort, so it never stands in for a system font of this script.
      if (script.files.some((file) => file !== BUNDLED_KR && taken.has(file))) continue
      if (await takeListed($, memory, chars, MIXED.has(script.name) ? CHARS_ALONE : 1, taken)) continue
      await takeFirst(
        $,
        memory,
        script.files.map((file) => (file === BUNDLED_KR ? $.plugin.root + '/' + file : file)),
        taken,
      )
    }
  } catch {
    // The fonts taken so far still draw their characters.
  }
  return [...taken.values()]
}

/**
 * Takes a font that fontconfig says holds the characters. A plain sans font
 * that holds them all is the first choice. Where none does, each of the
 * first `alone` characters is asked for in turn, and gets a font unless one
 * taken before holds it: eight for symbols and emoji, which seldom share one
 * font, and one for a script. Where that gives nothing, an odd font (a serif,
 * a monospaced one) that holds them all will do. True when fontconfig gave a
 * font for any of them.
 */
async function takeListed($: FontHost, memory: FontMemory, chars: readonly string[], alone: number, taken: Map<string, Uint8Array>): Promise<boolean> {
  const all = await listFonts($, memory, charsetPattern(chars))
  const plain = all.filter((font) => font.isPlain)
  if (plain.length > 0 || chars.length < 2) return takeBest($, memory, plain.length > 0 ? plain : all, taken)
  let isServed = false
  for (const char of chars.slice(0, alone)) {
    if (taken.size >= MAX_FONTS) break
    if (await takeBest($, memory, await listFonts($, memory, charsetPattern([char])), taken)) isServed = true
  }
  return isServed || (await takeBest($, memory, all, taken))
}

/** True when a font taken before is among the listed ones, or when one of the best three is read and taken. */
async function takeBest($: FontHost, memory: FontMemory, listed: readonly Listed[], taken: Map<string, Uint8Array>): Promise<boolean> {
  if (listed.some((font) => taken.has(font.file))) return true
  return takeFirst(
    $,
    memory,
    listed.slice(0, FC_TRIED).map((font) => font.file),
    taken,
  )
}

/** Reads the first of the paths that holds a font and takes it. True when one is taken, now or before. */
async function takeFirst($: FontHost, memory: FontMemory, paths: readonly string[], taken: Map<string, Uint8Array>): Promise<boolean> {
  for (const path of paths) {
    if (taken.has(path)) return true
    const bytes = await readFont($, memory, path)
    if (bytes === null) continue
    taken.set(path, bytes)
    return true
  }
  return false
}

/** The file's bytes, read in ranges; null when it is missing, not a file, empty or over 32 MiB. */
async function readFont($: FontHost, memory: FontMemory, path: string): Promise<Uint8Array | null> {
  const known = memory.kept.get(path)
  if (known !== undefined) {
    memory.kept.delete(path)
    memory.kept.set(path, known)
    return known
  }
  if (memory.missing.has(path)) return null
  try {
    const { kind, size } = await $.fs.stat(path)
    if (kind !== 'file' || size <= 0 || size > MAX_FONT_BYTES) throw new Error('not a font file the pack reads')
    const bytes = new Uint8Array(size)
    for (let offset = 0; offset < size; offset += CHUNK) {
      const { base64 } = await $.fs.read(path, { as: 'bytes', offset, length: Math.min(CHUNK, size - offset) })
      // A file that grew since the stat throws here, and counts as missing.
      bytes.set(Uint8Array.fromBase64(base64), offset)
    }
    memory.kept.set(path, bytes)
    const oldest = memory.kept.keys().next()
    if (memory.kept.size > FONTS_KEPT && oldest.done !== true) memory.kept.delete(oldest.value)
    return bytes
  } catch {
    memory.missing.add(path)
    return null
  }
}

/** fontconfig's outline fonts that match the pattern, best first; none where fontconfig is missing or fails. */
async function listFonts($: FontHost, memory: FontMemory, pattern: string): Promise<readonly Listed[]> {
  if (!memory.hasFontconfig) return []
  const known = memory.answers.get(pattern)
  if (known !== undefined) return known
  let found: readonly Listed[] = []
  try {
    const { exitCode, stdout } = await $.process.run(['fc-list', '-f', FC_FORMAT, pattern], { cwd: $.plugin.root, timeoutMs: FC_TIMEOUT_MS })
    if (exitCode === 0) found = rankFonts(stdout)
  } catch (error) {
    // No fontconfig on this system: it is not asked again in this load.
    if (oneLine(error).includes('ENOENT')) memory.hasFontconfig = false
  }
  if (memory.answers.size >= ANSWERS_KEPT) memory.answers.clear()
  memory.answers.set(pattern, found)
  return found
}
