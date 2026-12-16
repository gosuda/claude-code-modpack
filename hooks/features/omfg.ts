import type { EngineInterface, On } from 'claude-code'
import { callModel, type ModelCalls } from '../core/calls'
import type { ConfigPath } from '../core/config'
import type { Enabled, FeatureContext } from '../core/install'
import type { Outbound } from '../core/outbound'
import { oneLine } from '../core/receipts'
import { ruleFolder, type RuleBook } from '../core/rules'
import type { RuleFields } from '../core/rules.lib'
import { draftPrompt, readDraft, renderConversation, type Draft, type DraftInput, type Drafted } from './omfg.lib'

/** The most drafts one request makes before it gives up, as omp's MAX_ATTEMPTS. */
const MAX_ATTEMPTS = 3
/** How long one draft may take. */
const DRAFT_TIMEOUT_MS = 120_000
/** How many of the newest transcript rows a draft reads. */
const ROWS = 60
const SAVE = 'Save'
const CANCEL = 'Cancel'
const OVERWRITE = 'Overwrite'
const KEEP = 'Keep the old file'

/** Which rule features run in this load, so /omfg can say whether a rule it saved applies yet. */
export type Appliers = { readonly stream: boolean; readonly judged: boolean }

/** What one /omfg run needs. */
type Drafting = {
  readonly settings: Enabled<'omfg'>
  readonly rules: RuleBook
  readonly outbound: Outbound
  readonly appliers: Appliers
  readonly fellBack: (note: string) => void
  readonly calls: ModelCalls
}

/**
 * Serves /omfg <complaint>: omp's /omfg. The session's model drafts one rule
 * from the complaint and the recent conversation. The draft must read back
 * through the rule loader, or the model gets the reason and drafts again, up
 * to three times. The person sees the rule file in a question and saves it,
 * cancels, or types a change under Other, which makes a new draft. Only the
 * Save answer writes. The file goes to the rule dir setting, created only
 * where none stands; an existing file is replaced only after a second
 * question, and only as it stood then.
 *
 * The prompt passes the outbound gate as it is sent. Under -p no one can
 * answer, so nothing is written and the draft is shown. The output is for the
 * person alone.
 */
export function installOmfg(on: On, settings: Enabled<'omfg'>, fellBack: (note: string) => void, ctx: FeatureContext, appliers: Appliers): void {
  const { rules, outbound, calls } = ctx
  if (rules === undefined) throw new Error('no rule book was set up for this load')
  if (calls === undefined) throw new Error('no model calls were set up for this load')
  const drafting: Drafting = { settings, rules, outbound, appliers, fellBack, calls }

  on('command.run', { command: 'omfg' }, async ($, e) => ({ text: await omfg($, drafting, e.args), isTextDisplayOnly: true })).catch(() => ({
    text: '/omfg did not finish, and wrote nothing.',
    isTextDisplayOnly: true,
  }))
}

/** Registers /omfg for the session. */
export async function startOmfg($: EngineInterface): Promise<void> {
  await $.command.register({ name: 'omfg', description: 'Turn a complaint about what Claude keeps doing into a rule file.', argumentHint: '<complaint>' })
}

/** One run of /omfg: what it says. It never throws; a fault ends the run with its cause and a receipt. */
async function omfg($: EngineInterface, drafting: Drafting, args: string): Promise<string> {
  const complaint = args.trim()
  if (complaint === '') return 'Usage: /omfg <complaint>. Say what Claude keeps doing wrong.'
  try {
    const folder = await ruleFolder($, drafting.settings.ruleDir)
    if (folder === null) return '/omfg cannot write to ' + shown(drafting.settings.ruleDir) + ': HOME is not set.'
    const rows = await $.session.messages({ last: ROWS })
    let conversation: string
    try {
      // A refused read leaves the complaint alone to draft from.
      conversation = Array.isArray(rows) ? renderConversation(rows, (text) => drafting.outbound.redact(text)) : ''
    } catch (error) {
      return '/omfg sent nothing: the conversation could not be masked (' + oneLine(error) + ').'
    }
    const model = await $.session.model()
    let feedback: readonly string[] = []
    let previous: string | null = null
    for (;;) {
      const drafted = await draft($, drafting, model, folder, { complaint, conversation, feedback, previous })
      if (drafted.kind === 'refused') return drafted.reason
      const file = shown(drafting.settings.ruleDir) + '/' + drafted.name + '.md'
      const answer = await askPerson($, drafted.text + '\n\nSave this rule as ' + file + '? To change it, type the change under Other.', [SAVE, CANCEL])
      if (answer === null) return 'No answer, so nothing was written. The draft:\n\n' + drafted.text
      if (answer === CANCEL) return 'Not saved.'
      if (answer === SAVE) return await save($, drafting, folder + '/' + drafted.name + '.md', file, drafted)
      feedback = ['User requested this amendment before saving:\n' + answer]
      previous = drafted.text
    }
  } catch (error) {
    drafting.fellBack('/omfg failed: ' + oneLine(error))
    return '/omfg failed, and wrote nothing: ' + oneLine(error)
  }
}

/**
 * Up to MAX_ATTEMPTS drafts: each failed one goes back to the model with its
 * reason. A draft that reads as a rule, or why there is none.
 */
async function draft($: EngineInterface, drafting: Drafting, model: string, folder: string, input: DraftInput): Promise<Drafted> {
  const feedback = [...input.feedback]
  let previous = input.previous
  let last = ''
  for (let attempt = 1; attempt <= MAX_ATTEMPTS; attempt += 1) {
    let prompt: string
    try {
      prompt = drafting.outbound.redact(draftPrompt({ ...input, feedback, previous }))
    } catch (error) {
      return { kind: 'refused', reason: '/omfg sent nothing: the conversation could not be masked (' + oneLine(error) + ').', candidate: '' }
    }
    const reply = await callModel($, drafting.calls, { model, prompt, maxTokens: 4096, timeoutMs: DRAFT_TIMEOUT_MS, description: '/omfg: draft a rule' })
    if (reply.kind === 'failed') {
      drafting.fellBack('a draft failed: ' + reply.reason)
      return { kind: 'refused', reason: '/omfg got no draft from ' + model + ': ' + reply.reason + '. Nothing was written.', candidate: '' }
    }
    const drafted = readDraft(reply.text, folder)
    if (drafted.kind === 'draft') return drafted
    last = drafted.reason
    feedback.push('Attempt ' + attempt + ' failed: invalid rule (' + drafted.reason + ').\nFailed candidate:\n' + drafted.candidate)
    previous = drafted.candidate
  }
  return { kind: 'refused', reason: '/omfg found no usable rule in ' + MAX_ATTEMPTS + ' drafts, and wrote nothing. The last one failed: ' + last + '.', candidate: '' }
}

/**
 * Writes the rule where no file stands. Where one does, asks again, and
 * replaces it only at the version that answer saw. Then the rule book reads
 * the folders again.
 */
async function save($: EngineInterface, drafting: Drafting, path: string, file: string, drafted: Draft): Promise<string> {
  try {
    let written = await $.fs.write(path, drafted.text, { ifVersion: 0 })
    if (!written.isSet) {
      const answer = await askPerson($, file + ' already exists. Overwrite it?', [OVERWRITE, KEEP])
      if (answer !== OVERWRITE) return 'Not saved: ' + file + ' already exists and was kept.'
      written = await $.fs.write(path, drafted.text, { ifVersion: written.version })
      if (!written.isSet) return 'Not saved: ' + file + ' changed while you chose. Run /omfg again.'
    }
  } catch (error) {
    drafting.fellBack('a rule was not written: ' + oneLine(error))
    return 'Not saved: ' + file + ' could not be written (' + oneLine(error) + ').'
  }
  drafting.rules.forget()
  return 'Saved rule ' + drafted.name + ' to ' + file + '.' + notYet(drafted.rule, drafting.appliers)
}

/** Says when a saved rule does not apply yet, because the feature that reads its kind is off. */
function notYet(kind: RuleFields['kind'], appliers: Appliers): string {
  switch (kind) {
    case 'pattern':
      return appliers.stream ? '' : ' Stream rules is off, so it applies once you switch it on in /config.'
    case 'judged':
      return appliers.judged ? '' : ' Judged rules is off, so it applies once you switch it on in /config.'
    default: {
      const unknown: never = kind
      return unknown
    }
  }
}

/** The person's answer, trimmed, or null when the question was dismissed, could not be asked (-p), or came back empty. */
async function askPerson($: EngineInterface, question: string, options: readonly [string, string]): Promise<string | null> {
  const answer = await $.ui.ask(question, { options, header: '/omfg' }).catch(() => null)
  const trimmed = answer?.trim() ?? ''
  return trimmed === '' ? null : trimmed
}

/** The rule dir as the person wrote it: project-relative, under ~/, or absolute. */
function shown(dir: ConfigPath): string {
  switch (dir.root) {
    case 'project':
      return dir.path === '' ? '.' : dir.path
    case 'home':
      return dir.path === '' ? '~' : '~/' + dir.path
    case 'absolute':
      return '/' + dir.path
    default: {
      const unknown: never = dir.root
      return unknown
    }
  }
}
