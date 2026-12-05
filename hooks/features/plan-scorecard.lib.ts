// The reflector's plan route: where a plan's text comes from, and which
// plan files it may read.
//
// A modified port of dstack-reflector (Apache License 2.0, Copyright 2025
// cognitive-glitch), scripts/codex-reflector.py at commit ec7e529:
// _find_plan_for_session and _validate_plan_path. Changed from the source:
// rewritten in this pack's strict TypeScript; the plan comes from the
// ExitPlanMode result alone, its plan, else its filePath, with no search of
// the folder by time and no path read out of the result's text; the path
// rule compares the real paths the engine resolves.

import * as v from '../vendor/valibot/index.mjs'

/** The plans folder in Claude Code's own folder (CLAUDE_CONFIG_DIR, else ~/.claude), where alone a plan file is read. */
export const PLANS_DIR = 'plans'

// The parts of ExitPlanMode's result the route reads. Each is checked here: a path from a tool's result is untrusted.
const PlanResult = v.looseObject({ plan: v.nullish(v.string()), filePath: v.optional(v.string()) })

/** Where a plan's text is: in the result itself, at a file the result names, or nowhere. */
export type PlanSource =
  | { readonly kind: 'text'; readonly text: string; readonly path: string }
  | { readonly kind: 'file'; readonly path: string }
  | { readonly kind: 'none'; readonly reason: string }

/** The plan an ExitPlanMode result holds: its `plan` text, else the file at its `filePath`. */
export function planSource(result: unknown): PlanSource {
  const parsed = v.safeParse(PlanResult, result)
  if (!parsed.success) return { kind: 'none', reason: 'the ExitPlanMode result was not the shape it should be' }
  const { plan, filePath } = parsed.output
  if (plan !== null && plan !== undefined && plan.trim() !== '') return { kind: 'text', text: plan, path: filePath ?? '' }
  if (filePath !== undefined && filePath !== '') return { kind: 'file', path: filePath }
  return { kind: 'none', reason: 'the ExitPlanMode result held no plan' }
}

/**
 * Whether a plan file may be read: its real path is a .md file inside the
 * real plans folder. Both are real paths (every link followed), so neither
 * a link nor a look-alike folder such as plans2 leads out.
 */
export function isPlanFile(realPath: string, realPlansDir: string): boolean {
  const dir = realPlansDir.replace(/\/+$/, '')
  return dir !== '' && realPath.endsWith('.md') && realPath.startsWith(dir + '/')
}
