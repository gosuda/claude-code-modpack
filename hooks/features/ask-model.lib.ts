import type { ToolSpec } from 'claude-code'
import * as v from '../vendor/valibot/index.mjs'
import type { Provider, Settings } from '../core/config'
import { oneLine } from '../core/receipts'
import { CATALOG, type Completion } from '../core/routes'

// Pure logic of Ask model: the ask_model tool as the model reads it, its
// input, and its answer. The wiring is ask-model.ts.

/** The tool's short name; the model calls it mcp__<plugin>__ask_model. */
export const NAME = 'ask_model'

const isProvider = (key: string): key is Provider => Object.hasOwn(CATALOG, key)
/** The routes ask_model takes, in the catalog's order. */
const ROUTES: readonly Provider[] = Object.keys(CATALOG).filter(isProvider)

type AskSettings = Settings['ask_model']

/** The model a route asks: its setting, else the catalog's default, as Router.model picks it. */
function modelOf(settings: AskSettings, provider: Provider): string {
  return settings.routes[provider].model ?? CATALOG[provider].models[0].id
}

function routeLine(settings: AskSettings, provider: Provider): string {
  const notes = [CATALOG[provider].name, ...(provider === settings.defaultRoute ? ['the default'] : []), ...(settings.routes[provider].key === null ? ['no key set'] : [])]
  return '- ' + provider + ': ' + modelOf(settings, provider) + ' (' + notes.join(', ') + ')'
}

/**
 * ask_model as the session registers it: read-only, and safe to run beside
 * itself, so the model can ask two routes at once. Its description names each
 * route's model and whether its key is set, so the model picks a route that
 * can answer. Left out of the prompt's list (isDeferred unset), it waits
 * behind ToolSearch as an MCP server's tool does.
 */
export function toolSpec(settings: AskSettings): ToolSpec {
  return {
    name: NAME,
    description: [
      'Asks a model outside Claude one question and returns its answer, headed by the name of the model that answered and the tokens it read and wrote.',
      'The other model sees only the prompt: no conversation, files or tools. Put everything it needs in the prompt.',
      'The prompt leaves this machine for the provider, with known keys and secrets replaced. Use this tool only when the person asks to consult another model.',
      'Routes:',
      ...ROUTES.map((provider) => routeLine(settings, provider)),
    ].join('\n'),
    inputSchema: {
      type: 'object',
      properties: {
        prompt: { type: 'string', description: 'The whole question, with every piece of context the other model needs.' },
        route: { type: 'string', enum: ROUTES, description: 'The provider to ask. Leave it out to ask the default, ' + settings.defaultRoute + '.' },
      },
      required: ['prompt'],
      additionalProperties: false,
    },
    isReadOnly: true,
    isConcurrencySafe: true,
    searchHint: 'ask another model for a second opinion: MiniMax, Kimi (Moonshot), GLM (Z.ai), DeepSeek, OpenRouter',
  }
}

// ask_model's input as the call carries it; the call's own keys beside it are ignored.
// A missing prompt is a missing key, which the object's message names.
const AskInput = v.object(
  {
    prompt: v.pipe(
      v.string('prompt must be the question as text'),
      v.check((text) => text.trim() !== '', 'prompt must not be empty'),
    ),
    route: v.optional(v.picklist(ROUTES, 'route must be one of: ' + ROUTES.join(', ') + '; leave it out to ask the default')),
  },
  'prompt is missing: give the question as text',
)

/** ask_model's input, or why the call is refused. */
export type Input =
  | { readonly kind: 'input'; readonly prompt: string; readonly route: Provider | undefined }
  | { readonly kind: 'refused'; readonly reason: string }

/** Reads ask_model's input from the call, which the model wrote. */
export function readInput(call: unknown): Input {
  const parsed = v.safeParse(AskInput, call)
  if (!parsed.success) return { kind: 'refused', reason: 'ask_model: ' + parsed.issues.map((issue) => issue.message).join('; ') }
  return { kind: 'input', prompt: parsed.output.prompt, route: parsed.output.route }
}

/**
 * What the call answers: the provider's text headed by one line that names
 * the model and its token counts, or the failure's cause as the call's
 * error. The head comes first, so no answer text can pass for it, and the
 * model id the provider wrote is cut to one line.
 */
export function reply(provider: Provider, completion: Completion): { readonly result: string } | { readonly deny: string } {
  switch (completion.kind) {
    case 'completed': {
      const { model, usage, text } = completion
      const named = oneLine(model)
      const head = (named === '' ? 'A model it did not name' : named) + ' answered through ' + CATALOG[provider].name + ' (' + usage.inputTokens + ' input tokens, ' + usage.outputTokens + ' output tokens):'
      return { result: head + '\n\n' + text }
    }
    case 'failed':
      return { deny: completion.reason }
    default: {
      const unknownCompletion: never = completion
      return unknownCompletion
    }
  }
}
