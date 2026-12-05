import type { FsEntry, FsStat, On } from 'claude-code'
import type { ConfigPath, ModpackConfig } from './config'
import type { FeatureId } from './features'
import { oneLine, type Receipts } from './receipts'
import { parseRule, type Rule } from './rules.lib'

// The rule files Stream rules, Judged rules and /omfg share: read through
// $.fs from each rule folder, parsed (core/rules.lib.ts), and kept per load.
//
// The cache holds until a watched rule file changes or a session starts.
// Each classic.SessionStart (startup, resume, clear, compact) drops it, reads
// the folders again and answers watchPaths with them; classic.FileChanged on
// a rule file in one drops it again (seen live on Claude Code 2.1.337, in a -p
// session: a change, a new file and a removal each fire, inside the project
// and outside it). The watch covers what was there at session start:
// - A folder created later is not watched, so /omfg calls book.forget()
//   after it writes a rule.
// - A load that /config starts (a rule feature switched on, rules_dirs
//   changed) sets no watch. Whether one set before such a reload still
//   reaches the new load is not checked yet; until the next session start, its
//   first read may stay.
//
// Like core/judge.ts, loadRules takes $ as an argument, because validate
// refuses $ passed to a method.

/** The parts of $ the loader uses. The engine's $ is one. */
export type Host = {
  readonly fs: {
    readonly list: (path: string) => Promise<readonly FsEntry[]>
    readonly read: (path: string) => Promise<string>
    readonly stat: (path: string) => Promise<FsStat>
  }
  readonly session: { readonly root: () => Promise<string> }
  readonly env: { readonly get: (name: string) => Promise<string | undefined> }
}

/** A rule file or folder, by its short path (project-relative, ~/…, or absolute), and what is wrong with it. */
export type FileNote = { readonly file: string; readonly reason: string }

/** One read of the rule folders. */
export type RuleSet = {
  /** The rules, in folder order, then file name order; a name a folder before already took is left out. */
  readonly rules: readonly Rule[]
  /** Each rule file or folder that did not load, with why. */
  readonly skipped: readonly FileNote[]
  /** Each rule file that loaded with a part unsupported, and what. */
  readonly notes: readonly FileNote[]
  /** How many files are valid omp rules with no condition or question, which no feature here applies. */
  readonly inert: number
  /** Each folder read, absolute, whether or not it exists: what the session watches. */
  readonly folders: readonly string[]
}

/** The most rule files read from one folder: the read runs inside a hook's 10 s budget. */
export const MAX_FILES = 256
/** The largest rule file read, in bytes: 16 times omp's largest bundled rule, and parsed in under 0.3 s whatever it holds. */
export const MAX_BYTES: number = 64 * 1024

/**
 * The rule folders of one load of the module and the rules last read from
 * them. register.ts makes it (rulesFor) only while Stream rules, Judged rules
 * or /omfg is on.
 */
export class RuleBook {
  /** The folders, in the order their rules take a name: Stream rules' and Judged rules' rule dirs, then /omfg's. */
  readonly dirs: readonly ConfigPath[]
  readonly #report: (set: RuleSet) => void
  #loading: Promise<RuleSet> | null = null
  #folders: ReadonlySet<string> = new Set()

  constructor(dirs: readonly ConfigPath[], report: (set: RuleSet) => void) {
    this.dirs = dirs
    this.#report = report
  }

  /** Drops the rules read, so the next loadRules reads the folders again. Call it after writing a rule file. */
  forget(): void {
    this.#loading = null
  }

  /** Whether a path is a rule file in a folder the last read named. */
  reads(path: string): boolean {
    return path.endsWith('.md') && this.#folders.has(path.slice(0, path.lastIndexOf('/')))
  }

  /**
   * The read under way or kept, else a new one from `read`, kept until
   * forget(). A finished read names the folders reads() knows and leaves its
   * receipts. loadRules calls it; `read` never rejects.
   */
  share(read: () => Promise<RuleSet>): Promise<RuleSet> {
    if (this.#loading !== null) return this.#loading
    const loading = read().then((set) => {
      this.#folders = new Set(set.folders)
      this.#report(set)
      return set
    })
    this.#loading = loading
    return loading
  }
}

/** The /modpack lines for a read: files that did not load, then partial ones, then the count of inert ones. */
function reportLines(set: RuleSet): readonly string[] {
  const lines = [
    ...set.skipped.map((note) => 'rule file ' + note.file + ' skipped: ' + note.reason),
    ...set.notes.map((note) => 'rule file ' + note.file + ': ' + note.reason),
  ]
  if (set.inert > 0) {
    lines.push((set.inert === 1 ? '1 rule file has' : set.inert + ' rule files have') + ' no condition or question, so no feature here applies it')
  }
  return lines
}

/**
 * This load's rule book while Stream rules, Judged rules or /omfg is on, else
 * null. Each of them that is on gets a receipt in /modpack for every rule
 * file that did not load, or loaded in part.
 */
export function rulesFor(config: ModpackConfig, receipts: Receipts): RuleBook | null {
  const users: FeatureId[] = []
  const dirs: ConfigPath[] = []
  const use = (id: FeatureId, more: readonly ConfigPath[]): void => {
    users.push(id)
    for (const dir of more) if (!dirs.some((known) => known.root === dir.root && known.path === dir.path)) dirs.push(dir)
  }
  if (config.stream_rules.enabled) use('stream_rules', config.stream_rules.ruleDirs)
  if (config.judged_rules.enabled) use('judged_rules', config.judged_rules.ruleDirs)
  if (config.omfg.enabled) use('omfg', [config.omfg.ruleDir])
  if (users.length === 0) return null
  return new RuleBook(dirs, (set) => {
    for (const line of reportLines(set)) for (const id of users) receipts.fellBack(id, line)
  })
}

/**
 * The absolute folder a rule-dir setting names: a relative one under the
 * session's project root ($.session.root(), not the shell's working
 * directory), ~/ under HOME, an absolute one as written. Null when it is
 * under ~/ and HOME is unset. /omfg writes where this points.
 */
export async function ruleFolder($: Pick<Host, 'session' | 'env'>, dir: ConfigPath): Promise<string | null> {
  switch (dir.root) {
    case 'project':
      return join(await $.session.root(), dir.path)
    case 'home': {
      const home = await $.env.get('HOME')
      return home === undefined || home === '' ? null : join(home, dir.path)
    }
    case 'absolute':
      return '/' + dir.path
    default: {
      const unknown: never = dir.root
      return unknown
    }
  }
}

const join = (base: string, path: string): string => (path === '' ? base : base.replace(/\/+$/, '') + '/' + path)

/** How /modpack names a file in a rule folder: project-relative, under ~/, or absolute. */
function shortPath(dir: ConfigPath, name: string): string {
  const folder = dir.root === 'home' ? join('~', dir.path) : dir.root === 'absolute' ? '/' + dir.path : dir.path
  return name === '' ? folder || '.' : folder === '' ? name : join(folder, name)
}

const isMissing = (error: unknown): boolean => /ENOENT\s*$/.test(error instanceof Error ? error.message : String(error))

type Outcome =
  | { readonly kind: 'rule'; readonly rule: Rule; readonly note: string | null }
  | { readonly kind: 'skipped'; readonly reason: string }
  | { readonly kind: 'inert' }
  | { readonly kind: 'none' }

/** One directory entry: a rule, a fault, or nothing to read (a disabled rule, a folder, a non-file link). */
async function readEntry($: Host, folder: string, entry: FsEntry): Promise<Outcome> {
  const path = folder + '/' + entry.name
  let size = entry.size
  if (entry.kind === 'dir') return { kind: 'none' }
  if (entry.kind === 'other') {
    if (!entry.isLink) return { kind: 'none' }
    let stat: FsStat
    try {
      stat = await $.fs.stat(path)
    } catch (error) {
      return { kind: 'skipped', reason: 'is a link that could not be followed: ' + oneLine(error) }
    }
    // A link that leads nowhere stats as other (seen live on Claude Code 2.1.337).
    if (stat.kind === 'other') return { kind: 'skipped', reason: 'is a link that leads to no file' }
    if (stat.kind === 'dir') return { kind: 'none' }
    size = stat.size
  }
  if (size > MAX_BYTES) return { kind: 'skipped', reason: 'is larger than ' + MAX_BYTES / 1024 + ' KiB' }
  let text: string
  try {
    text = await $.fs.read(path)
  } catch (error) {
    return { kind: 'skipped', reason: 'could not be read: ' + oneLine(error) }
  }
  const parsed = parseRule(path, text)
  switch (parsed.kind) {
    case 'rule':
    case 'skipped':
    case 'inert':
      return parsed
    case 'disabled':
      return { kind: 'none' }
    default: {
      const unknown: never = parsed
      return unknown
    }
  }
}

/** Reads every rule folder in order. It never throws: each fault is a skipped entry. */
async function readRules($: Host, dirs: readonly ConfigPath[]): Promise<RuleSet> {
  const rules: Rule[] = []
  const skipped: FileNote[] = []
  const notes: FileNote[] = []
  const folders: string[] = []
  const names = new Set<string>()
  let inert = 0
  for (const dir of dirs) {
    let folder: string | null
    try {
      folder = await ruleFolder($, dir)
    } catch (error) {
      skipped.push({ file: shortPath(dir, ''), reason: 'its place could not be found: ' + oneLine(error) })
      continue
    }
    if (folder === null) {
      skipped.push({ file: shortPath(dir, ''), reason: 'HOME is not set' })
      continue
    }
    folders.push(folder)
    let listed: readonly FsEntry[]
    try {
      listed = await $.fs.list(folder)
    } catch (error) {
      if (!isMissing(error)) skipped.push({ file: shortPath(dir, ''), reason: 'could not be listed: ' + oneLine(error) })
      continue
    }
    const files = listed.filter((entry) => entry.name.endsWith('.md')).sort((a, b) => (a.name < b.name ? -1 : a.name > b.name ? 1 : 0))
    if (files.length > MAX_FILES) skipped.push({ file: shortPath(dir, ''), reason: 'holds ' + files.length + ' rule files; the first ' + MAX_FILES + ' were read' })
    const outcomes = await Promise.all(files.slice(0, MAX_FILES).map((entry) => readEntry($, folder, entry)))
    for (const [index, outcome] of outcomes.entries()) {
      const file = shortPath(dir, files[index]?.name ?? '')
      switch (outcome.kind) {
        case 'rule':
          if (names.has(outcome.rule.name)) break
          names.add(outcome.rule.name)
          rules.push(outcome.rule)
          if (outcome.note !== null) notes.push({ file, reason: outcome.note })
          break
        case 'skipped':
          skipped.push({ file, reason: outcome.reason })
          break
        case 'inert':
          inert += 1
          break
        case 'none':
          break
        default: {
          const unknown: never = outcome
          return unknown
        }
      }
    }
  }
  return { rules, skipped, notes, inert, folders }
}

/**
 * The rules, read once per load and kept until book.forget() or a change the
 * session watches. Calls made while a read is under way share it. It never
 * throws; each rule file that did not load is in skipped, and in /modpack.
 */
export function loadRules($: Host, book: RuleBook): Promise<RuleSet> {
  return book.share(() => readRules($, book.dirs))
}

/**
 * Keeps the book current: each session start drops it, reads the folders
 * again and asks the session to watch them; a change to a rule file in one
 * drops it. register.ts calls this only while the book exists.
 */
export function watchRules(on: On, book: RuleBook): void {
  on('classic.SessionStart', async ($, e, next) => {
    const answer = await next(e)
    book.forget()
    const set = await loadRules($, book)
    return { ...answer, watchPaths: [...(answer.watchPaths ?? []), ...set.folders] }
  }).catch(($, e, next) => next(e))

  on('classic.FileChanged', async ($, e, next) => {
    if (book.reads(e.file_path)) book.forget()
    return next(e)
  }).catch(($, e, next) => next(e))
}
