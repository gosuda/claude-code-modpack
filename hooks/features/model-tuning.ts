import type { On } from 'claude-code'
import { PLUGIN } from '../core/features'
import type { Enabled, FeatureContext } from '../core/install'
import { tuningText } from './model-tuning.lib'

const SECTION = PLUGIN + ':model-tuning'

/**
 * Appends the tuning section for the model each request is for. Each model's
 * text is worked out once per load and the same string is handed back after,
 * so the prompt prefix the cache keys on holds. The text is the pack's own
 * fixed table and holds nothing of the person's, so it needs no outbound gate.
 */
export function installModelTuning(on: On, settings: Enabled<'model_tuning'>, fellBack: (note: string) => void, ctx: FeatureContext): void {
  const texts = new Map<string, string | null>()
  const textFor = (model: string): string | null => {
    const known = texts.get(model)
    if (known !== undefined) return known
    const text = tuningText(model, settings.weight)
    texts.set(model, text)
    return text
  }

  on('prompt.compose', async ($, e, next) => {
    const composed = await next(e)
    const text = textFor(e.model)
    return text === null ? composed : { sections: [...composed.sections, { id: SECTION, text, scope: 'session' }] }
  })
}
