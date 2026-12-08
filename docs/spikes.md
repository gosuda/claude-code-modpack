# Spikes

Each spike answers one question that the mod API types leave open. Wave 0 asked the questions, and later waves added their checks under each one. Every spike ran in a scratch copy outside all git worktrees, loaded with `claude --plugin-dir`. The runs used Claude Code 2.1.336 and 2.1.337, because the CLI updated itself partway through.

- **Code Mode off** ran headless (`claude -p`). Code Mode never turns on in that mode.
- **Code Mode on** ran as an interactive session driven through tmux.

Model spend for Wave 0 was about $0.50.

The raw receipts stay on the machine that ran them and are not in this repository, because they hold session ids and local paths. Raw receipts here means hook records, stream-json output and debug logs. Each finding below names the run it comes from.

## Summary

| # | Question | Verdict | What the pack does |
|---|---|---|---|
| S1 | Do script calls raise the tool hooks, and do rewrite, deny and `context` reach the model? | pass for Bash, Write and Edit, and for a refusal the script catches | Advisory text goes through `tool.call`'s `context`, never through `tool.run`'s |
| S2a | Does a non-Claude model id set at `agent.spawn` reach the request body? | pass | The routing mark is the route's model id |
| S2b, S2c, S2f | Does a tag survive, does SSE stream live, and do five providers finish a tool loop? | not run against a real provider: needs keys | A local stand-in streamed live and finished the 3-step loop (S2, Wave 5 verify). The real providers are owed |
| S2d | One real body for the allowlist | partial | The allowlist below. No `tool_reference` block was seen on the wire |
| S2e | Is a body over 4 MiB visible to the hook? | pass | No context cap for routed agents |
| S2, threads | Do a routed agent's later requests survive Message Threads? | fail in Wave 5; pass with the Waves 6–7 fix | Subagent routing sets `CLAUDE_CODE_TETHER_LIVE=0` at session start, so routed agents send whole requests |
| S3 | Can a `turn.step` abort-and-retry carry a reminder? | fail | The plan's fallback: prose rules do not interrupt |
| S4a–c | `/config` rows, `config.describe` relabel and hide, `config.set` deny | pass | One labelled row per field; settings hide while their switch is off, unless their saved value was refused |
| S4d | `/plugin configure` sets a secret | pass | Keys come first in the dialog and go to the credentials store. The dialog skips `config.set`, so `parse` checks what it saves, a toast counts the problems and a refused row says why. A shipped default never changes without a migration |
| S4e | Does a switch-off reload remove the feature's parts? | pass with a fallback | Hooks, commands and agent types go; a tool stays, and a core `tool.list` hook removes it |
| S4f | Do about 50 `userConfig` fields load? | pass | The field shape below |
| S5 | Vendored Valibot and re2js under strict `tsc` | pass | `declaration: true` and `skipLibCheck: true` |
| S6 | OpenRouter Decisions | not run: needs a key | Checked against a local fake judge only. The real service is owed |
| S7 | Does `DISABLE_NON_ESSENTIAL_MODEL_CALLS` refuse the plugin's model calls? Is `$.env.set` visible? | partial | The variable refuses nothing. Privacy sets `DISABLE_TELEMETRY` with `$.env.set` at session start, which stopped the telemetry batches in Wave 2; it writes no settings file. Hook-level evidence only, as accepted on 2026-12-04 |
| S8 | Secret masking | pass in both modes, REPL and Poll rows included; restore through environment variables passes in auto mode (Wave 2b); names survive a resume (Wave 3); a Code Mode script gets command output masked at `tool.call` (Wave 4–5 verify) | Masks rows at every `session.append` door as names of variables it sets with `$.env.set` (literal names only), and keeps each name's tag with the conversation. Bash runs as written; file content gets the values at `tool.call`, innermost of the pack's hooks |
| S9 | Can project settings set plugin options? | pass | Options never come from project or local settings |
| S10 | Hook order within one plugin | pass | The first registered hook is outermost, so the unmask hook is registered last |
| S11 | Does nomnoml run in the mod environment? | pass | Runs in-process, with no bun or node fallback |
| S12 | resvg-wasm SVG to PNG, and which terminals show it | partial | The terminal gets the PNG as an `Image` whose alt is D2's text drawing, or the source. tmux without passthrough draws the alt (Wave 3). A picture in a real terminal is owed |
| S13 | d2 through `$.process.run` | pass | Stdin, with `d2 validate --json` for `check_diagram` |
| S14a | Desktop `AssistantMessage` drawn as `Svg` | kit tests only: no desktop session | An `AssistantMessage` hook draws each closed top-level `d2` or `nomnoml` fence as `Svg` and each `mermaid` fence as the notice line. It passes kit tests on desktop, VS Code and mobile; live checks are owed |
| S14b, S14c | `SendUserFile` guard | blocked: no session offered the tool | A `tool.call` guard refuses a `SendUserFile` that would show Mermaid, checked in the kit only. The Write/Edit guard is the verified layer |

## Findings

### S1: script calls, rewrite, deny, context

Runs: a3 `off` (headless, haiku) and a3 `on`, `on2`, `on3` (Code Mode on, sonnet).

**Hooks raised by script calls.** Under Code Mode, a script's `$` raises `tool.call` and `tool.run` under `Bash`, and `write()` raises `tool.call` under `Write`. The `tool_use_id` is `repl_<uuid>`.

**Rewrite.** The rewrite reaches the tool in both modes.

**Deny.**
- Code Mode off: the deny arrives as the call's `<tool_use_error>`.
- Code Mode on: the deny becomes the script's thrown error, `write <path>: <reason>`, followed by an "Inner tool errors" line. The model quoted the reason in both modes.

**`tool.call` context.**
- Code Mode off: delivered as a `hook_additional_context` system block.
- Code Mode on: delivered once per run of code for each distinct string. The engine drops repeats and states a cap of 50 messages or 50,000 characters per run. No run reached that cap.

**`tool.run` context.** Delivered with Code Mode off. Not delivered for a script's call with Code Mode on, in two runs. The on and off arms also differ in session type, model and settings, so this is an observation; the mechanism is not established.

**Async dispatch.** A `tool.call` hook on `REPL` sees only the dispatch: `next` resolves with `asyncDispatched: true` before the script's inner calls run.

**Wave 2 checks.** Run w2-verify `on`: Code Mode on, sonnet, every Wave 2 switch on, with a second plugin that recorded each `tool.call` it saw.
- `edit()` inside a script raises `tool.call` under `Edit`, with a `repl_` id. A placeholder in its `old_string` was restored, and the file got the real value.
- A script that catches a refusal still lets the model see it. The script ran ``try { await $`echo '<unknown placeholder>'` } catch {}`` and ended normally. The eval's event still carried a `<refused>` block, "Tool calls that were refused while this script ran:", naming Bash and quoting the reason, and the model quoted it.
- An uncaught refusal throws `ShellError: Command failed with exit code 1`. The UI shows "1 action not run · permission denied" with the reason.
- The recording plugin's `tool.call` hook has no matcher. It saw the scripts' inner Bash, Edit and Read calls, and none of the 13 REPL or 9 Poll calls. Wave 0's a3 hook, matched on `REPL`, did see the dispatch. The loop guard refused the fifth of six identical `$` calls made in six separate scripts, so a REPL dispatch did not reset its count.

**Not exercised:** a REPL hook under a mode that asks for permission.

What the pack does:
- Every advisory string goes through `tool.call` `context`, and each string names its call (a path or a command).
- `session.append` carries only what `tool.run` would have attached.
- The loop guard keys a script's calls by tool and input like any other call.

### S2a: route mark

Run: a1 `run4-s2a`.

- An `agent.spawn` hook set `model: "minimax-m2"` for an Explore agent.
- Every request that agent sent carried that model id, and api.anthropic.com answered 404. That covered `/v1/messages`, `/v1/messages/count_tokens` and the retries. The parent loop stayed on Claude.
- Routing therefore also has to rewrite `count_tokens` or answer it locally.
- On a non-2xx answer, `next` returns `isStreaming: true` with empty text, so the hook sees only the status.
- The agent tool is named `Task` in the init event and `Agent` on the wire.

### S2d: body shape

Runs: a1 `run1`, `run4-s2a` and `run8-s2d-toolref`.

The main body's top-level keys:
- `model`, `messages`, `system`, `tools`, `metadata.user_id`, `max_tokens` and `stream`;
- `thinking` (adaptive), `context_management`, `data_flow`, `output_config` and `diagnostics`.

Other observations:
- Each tool entry carries `eager_input_streaming`, and the main loop also sends the `advisor` server tool.
- The body is a plain JSON string, and `count_tokens` sends `{model, messages, tools}`.
- No `tool_reference` block reached the wire in any run, including a ToolSearch run.

For a non-Anthropic route, the allowlist drops or translates:
- `metadata`, `thinking`, `context_management`, `data_flow`, `diagnostics` and `output_config`;
- `eager_input_streaming`, the `advisor` tool and any `tool_reference` block.

Still owed:
- whether `cache_control` passes;
- a capture under real tool deferral (many MCP tools).

### S2e: large bodies

Runs: a1 `run5`, `run6`, `run7`, `run9` and `run10`.

- A 5,434,328-byte `/v1/messages` body (eight images) reached `http.fetch` whole.
- The hook could deny it, rewrite it at the same origin, or rewrite it to a loopback sink, which received all 5,434,772 bytes.
- The 4 MiB `HttpInit.body` cap does not bind a rewrite of an engine request.
- A text prompt over 4 MiB is refused locally ("Prompt is too long") before any request.

### S2, Wave 5 verify: Message Threads, auto mode and the routed body

Run w5-verify, 2.1.337. An observer plugin, loaded second, sent each request bound for a provider to a local stub, which recorded it as it arrived. Loop guard, Secret masking, Model tuning, Privacy, Ask model and Subagent routing (Explore on MiniMax) were on. Raw receipts: `~/.local/share/claude-code-modpack/spikes/wave45/w5-verify/`.

- **Message Threads stop a routed agent at its second request.** When a session uses Message Threads, each request after an agent's first carries `thread: {type: "continue"}` and only the new turns. Subagent routing refuses it, because no provider holds the earlier turns, and the agent ends with that error. The Waves 6–7 fix is in the next section.
  - `-p` with `CLAUDE_CODE_TETHER_LIVE=1` in flag settings (run `C-p-tether1`): the main loop sent create, then continue. Explore's first request went to the stub, and its second was refused.
  - Interactive, Code Mode off, with that variable and `CLAUDE_CODE_ATTRIBUTION_HEADER=1` (`I4`): refused at the second request.
  - The prescribed `-p` form (`A-p-default`) used no thread in this session, and the 3-step loop finished.
  - `CLAUDE_CODE_TETHER_LIVE=1` with `CLAUDE_CODE_ATTRIBUTION_HEADER=0` (`D`): no thread, and the loop finished. The engine's log line says this setting "turns off this client's billing line, so this session does not use Message Threads".
  - Interactive, Code Mode on, threads forced on (`I3`): the main loop threaded, but the routed agent sent no continue and finished. Each of its steps had stopped for an approval (next item). Why it sent no continue is not established.
  - From the engine's code, read but not run: `CLAUDE_CODE_TETHER_LIVE` decides when it is set. Otherwise a server-side flag decides, and an `ANTHROPIC_BASE_URL` that names another host turns threads off. If so, routing can work in one session and fail in the next.
  - The user's settings set `CLAUDE_CODE_ATTRIBUTION_HEADER=0`, which `-p --setting-sources project,local` does not read. Run `D` shows only that this setting turns threads off. Whether it explains why w5-route's `-p` runs threaded and its interactive runs did not is not established.
- **Auto mode did not check a routed agent's actions.** With Code Mode on, each of the routed Explore's three REPL scripts asked "Auto mode can't check actions in this session, so this one needs your approval" (`I1`, `I3`). The main loop's own scripts in the same session ran without asking. With Code Mode off, the routed agent's one Read in `I4` did not ask. The engine's own text says the check runs on Anthropic's server; that a provider does not run it is inferred, not seen. Not run: such an action under `-p` with no allow rule. The next section adds runs with Privacy off and on.
- **The body.** The stub saw only these headers: accept, accept-encoding, anthropic-version, authorization (the route's key), connection, content-length, content-type, host and user-agent (`cc-modpack/0.1.0`). Top-level keys were model, messages, system, tools, max_tokens and stream; count_tokens sent model, messages and tools. No body held `metadata`, `user_id`, `thread`, `cache_control`, `defer_loading`, a tool `type`, a `tool_reference` block or the billing line. The seeded AWS key reached the stub 0 times. Each tool_result after the read carried `$CCMP_AWS_ACCESS_KEY_1` and no `REDACTED` token, so masking, not redaction, removed the key.
- **Streaming.** The stub wrote the answer's text pieces 1.2 s apart. Each reached the agent's `turn.step` 6 to 7 ms after it was written, with Code Mode on and off.
- **No tuning text for MiniMax-M4.** The routed system prompt ended with Claude Code's own text. `tuningText(model, 'auto')` returns null for MiniMax-M4 and deepseek-flash, two catalog models (checked with bun).
- **A provider error.** A 401 from the stub ended the agent with "Refused by Subagent routing: MiniMax answered HTTP 401", with Code Mode on and off. The engine shows the model this refusal as HTTP 403 invalid_request. The provider's own message cannot be read (S2a).
- **ask_model** answered "openai/gpt-5.6-terra-stub answered through OpenRouter (21 input tokens, 43 output tokens):" and then the stub's text, with Code Mode on and off. The request went to `https://openrouter.ai/api/v1/messages` with only model, max_tokens (32,000) and messages. With Ask model off, the `-p` init event listed no cc-modpack tool, and a Code Mode script's `tools.list()` held none.
- In every run, the main loop's requests went to api.anthropic.com on Claude models.

### S2, Waves 6–7: the threads fix, child agents and the review request

Run w45b-fix, 2.1.337, set up as w5-verify: a recording plugin loaded first, the observer loaded last, and a local stand-in for api.minimax.io. Explore went to MiniMax with a fake key; several runs also routed general-purpose, and `L1c` started one. Raw receipts: `~/.local/share/claude-code-modpack/spikes/wave67/w45b-fix/`.

- **Threads before the fix** (`P0`: `-p`, the Wave 5 build, `CLAUDE_CODE_TETHER_LIVE=1` in flag settings): the main loop sent `thread: create`, then `continue`. The routed Explore's first request reached the stand-in. Its second was a continue, and Subagent routing refused it.
- **The fix by hand** (`P1`): a probe plugin set `CLAUDE_CODE_TETHER_LIVE=0` with `$.env.set` at session start. No request carried a thread, and the routed loop finished on the stand-in.
- **The fix as built** (`L1`, `L2`): Subagent routing sets the variable to `0` at session start. In `L1` (`-p`, the variable `1` in flag settings), no request carried a thread, and two Explore agents finished their loops. In `L2` (interactive, Code Mode on, the variable `1` and `CLAUDE_CODE_ATTRIBUTION_HEADER=1`), no request carried a thread, and the loop finished.
- **A child of a routed agent** (`L1c`): a general-purpose agent on MiniMax started a Plan agent. Plan has no route, and it started on the main conversation's model, not on its parent's.
- **The review at an agent's end** (`L6`, `L7`, `L8`: interactive, Code Mode on, auto mode): as a routed agent ended, Claude Code sent one more `/v1/messages` request on the agent's model, with `max_tokens` 0, no `stream` and a `safeguards` field. Subagent routing answered it with an empty reply (`stop_reason: max_tokens`) and sent nothing on. Just before it, a `count_tokens` request whose one message is the word "foo" went to the stand-in. Claude Code then checked the agent's work with a request of its own to Claude. `L2` to `L4` sent no such request; what decides it is not established.
- **Auto mode and a routed agent, Code Mode on.** With Privacy off (`L3`, `L4`), nothing asked: a request to Claude went out after each of the routed agent's requests. With Privacy on (`L7`, `L8`), no such request went out, and each of the agent's scripts asked "Auto mode can't check actions in this session, so this one needs your approval". The prompt named the Explore agent and showed the agent's one-line summary of the script. Its default answer was No.
- **The routed body.** All 62 requests the stand-in got, in 11 runs, carried the same headers: accept, accept-encoding, anthropic-version, authorization, connection, content-length, content-type, host and user-agent (`cc-modpack/0.1.0`). Each `/v1/messages` body held model, messages, system, tools, max_tokens and stream. Each `count_tokens` body held model and messages, plus tools when the engine sent them. The engine's own fields (`metadata`, `thinking`, `context_management`, `safeguards`, `data_flow`, `output_config`, `diagnostics`, `thread`) never passed.
- **No pack text in a routed agent's prompt.** With Secret masking on (`L3`), the routed system prompt and task held no text of the pack's: `prompt.compose` sections reach main-loop requests only. The final build adds a line to each new agent's task instead (S8).

### S3: `turn.step` abort and retry

Runs: a4 `s3-pass`, `s3-hold` and `s3-pass-resume`.

- A second `next(e)` after an abort resends the same pinned request, and the rule text is nowhere in it. The model wrote the forbidden word again.
- A `$.session.append` row resolves at once, but is held until after the retry. It then rides the next turn as a plugin note, and the model complied there.
- **Pass-through mode** (forwarding the chunks): the chunks yielded before the abort stay as their own assistant row, and are very likely sent again.
- **Hold-all mode** (yielding nothing from the aborted stream) leaves no partial behind.

What the pack does: the plan's fallback. Prose rules do not interrupt; their reminder rides the next request. Any feature that aborts a step must hold back the aborted stream's chunks.

### S4a–c, S4e: `/config` rows and reloads

Runs: `verify/s4` (2.1.337).

**Setup.** Two inline plugins loaded into an interactive session in tmux. The session used a throwaway `CLAUDE_CONFIG_DIR` and was never logged in, so it made no model calls and its user settings were a scratch file. A checksum of the real `~/.claude/settings.json` was the same before and after.
- `spike-s4` owned four rows: a switch, a choice, a text and a number.
- `spike-s4-driver` changed them with `$.config.set`. A plugin's own `config.set` hooks do not see its own `$.config.set`, which is why a second plugin was needed.

**S4a: rows draw.**
- Each field draws as one `/config` row, in manifest order. The menu adds `· <plugin>` after the label: `S4 · Alpha · spike-s4  on`, `S4 · Alpha level · spike-s4  low ›`.
- Searching the menu finds the rows. A text row opens an editor with a Save line.
- `$.config.list()` returns the rows with keys `<plugin>.<field>`, `kind` (`boolean`, `choice`, `text`, `number`) and `options`.

**S4b: describe.**
- A `config.describe` hook relabels every row.
- It hid the choice row while the switch was off. The open menu dropped the row at the reload and showed it again when the switch went back on.

**S4c: set.**
- A `config.set` deny came back to the setting plugin as `{ deny }`. In the menu it showed as a banner, `S4-DENY-11: a note may not say bad`, and the row kept its value.
- An allowed change was written to `pluginConfigs["spike-s4@inline"].options` in user settings. It reloaded the module with the new options (`spike-s4: options changed — reloaded (4 hooks: …)`).

**S4e: switch-off reload.** After the switch went off and the module reloaded without registering its tool or command:
- The hooks were the new module's.
- The command was gone (`Unknown command: /s4cmd`).
- The agent type was gone: `$.agent.spawn` of it answered `Agent type 'spike-s4:s4agent' not found`.
- The tool `mcp__spike-s4__s4_tool` was still listed 25 s later.
- A `tool.list` hook in the reloaded module that drops the tool while the switch is off removed it from `$.tool.list()`. No `$.ui.invalidate("tool.list")` was needed: the engine raised `tool.list` again after the reload.

**Headless sessions.** `$.config.list()` in `claude -p` lists no plugin rows, and `$.config.set` on one rejects with "no /config row with key". Test rows in an interactive session.

**`session.start` budget.** An interactive `session.start` hook has a 10 s budget. Past it, the hook is reported as skipped but keeps running.

What the pack does:
- The switches and their settings are rows in manifest order.
- Labels leave out the pack's name, which the menu adds itself.
- `config.describe` hides the settings of off features. A row whose saved value `parse` refused shows anyway, with a note (S4d).
- `config.set` refuses bad values with a reason.
- The always-on core removes the tools of switched-off features in a `tool.list` hook. Agent types and commands need nothing: a reload drops them.

### S4d: `/plugin configure`

Run in Wave 1 verification, in a throwaway `CLAUDE_CONFIG_DIR` with a fake key. Receipts: `wave1/w1-verify/caps/44` to `51`.

- With `--plugin-dir` the plugin id is `cc-modpack@inline`. One dialog lists all 68 fields, keys last.
- A saved key goes to the config folder's `.credentials.json`, never to `settings.json`. The real `~/.claude/.credentials.json` was checked with `stat` only, and its mtime did not change.
- Saving reloads the module. `/modpack` then shows the key as set, and the debug log holds no copy of it.
- The dialog does not run `config.set`. It saved `http://bad.example` as the judge base URL; `parse` fell back to the default and `/modpack` listed the problem.
- The dialog writes every boolean and choice value, defaults included, into user settings, and draws text and number defaults blank.

What the pack does:
- The six key fields come first in the manifest, so the dialog shows them first. The first one's title says to enter keys there and change the rest in `/config`, and its description adds why: the dialog skips the pack's checks and saves every value it shows. The README says the same.
- `parse` never trusts a value because it was saved. A refused value takes its default. A toast at session start, and so at each reload, counts the problems and points to `/modpack`. The refused row shows in `/config`, even while its feature is off. Its label ends "(refused, using <default>)", and its description gives the reason and the default in use.
- Once the pack is released, a shipped default never changes without a migration, because the dialog writes defaults into user settings.

**Wave 2b checks.** Run w2b-core `live`, 2.1.337: an interactive session in a throwaway config folder that was never logged in, with `judge_base_url: "http://bad.example"` and `loop_guard_limit: 0` seeded in its user settings. Receipts: `~/.local/share/claude-code-modpack/spikes/wave2b/w2b-core/`.
- The dialog listed the six key fields first. It draws the focused field's description under the list. At 200 by 50 the list ran past the screen and the description was cut off; at 200 by 120 the TypeSafe key's guidance showed. So the first key's title carries the guidance too: "TypeSafe key · enter keys here, change the rest in /config" drew whole at 200 by 50.
- A toast at start read "cc-modpack: 2 option problems. Each uses its default. Run /modpack.". `/modpack` listed both problems. The Wave 2b verifier then changed a row in `/config`: the reload drew the toast's title alone above the open panel, and the toast was gone when the panel closed. So the refused row's label is what a `/config` user sees.
- In `/config` both refused rows showed, though Stop gate and Loop guard were off: "Judge · base URL (refused, using the default)" and "Loop guard · limit (refused, using 4)".
- The menu's editor for a row drew the manifest's description, not the one `config.describe` answered, though `$.config.list` returned the answered one. The list draws no description for a plugin row. So the label carries the refusal.
- Each launch in that folder re-laid `.claude-plugin/types/claude-code-tools/index.d.ts` from its own tool list, even with `--strict-mcp-config`. The file was restored from a snapshot.

### S4f: `userConfig` shape

Runs: a1 `run1` and the `validate` and `plugin test` logs.

`userConfig.<key>` takes these fields:
- `type`: `string`, `number`, `boolean`, `directory` or `file`;
- `title`, which is required;
- `description` and `default`;
- optional `sensitive: true`;
- optional `options: string[]`, for strings only; the default must be one of the options.

So a choice row is a string with `options`, a text row is a plain string, a number row is a number, and a switch is a boolean.

Fifty fields with defaults pass `claude plugin validate`, and `register` received all fifty. Four cautions:
- Sensitive values arrive as plain values.
- `validate` does not catch a string default on a number field.
- In `claude plugin test`, `test(name, { options }, body)` overrides reach `register`, but a test must install `mock.env(on, vars)` or hook `env.get`. Without that, every hook that reads `$.env` is skipped.
- An option of the wrong type fails the module's load, in the kit (a string for a boolean) and live (Wave 2b run w2b-core `live`, a string for a number): `cc-modpack: hooks module did not load: options do not fit plugin.json userConfig: Loop guard · limit must be a number`, and `/modpack` was an unknown command. So `parse` only sees values of the declared type, and a wrong-typed value turns the whole pack off.

### S5: vendoring and strict TypeScript

Runs: a1 `run1` and the `tsc` logs.

- Valibot 1.6.0 and re2js 2.10.0 import by relative path and ran inside an engine hook.
- With `strict` and the ten flags, `isolatedDeclarations` needs `declaration: true`; without it, `tsc` reports TS5069. With it, TypeScript 7.0.2, 6.0.3 and 5.9.3 all report 0 errors.
- `skipLibCheck: true` is required, because Valibot's `.d.mts` names `Blob` and `File` without the DOM lib.
- `claude -p --plugin-dir` does not lay `.claude-plugin/types/`. An interactive `--plugin-dir` load does: it lays the types, a `.gitignore` of `*`, and a mod `tsconfig.json` that extends them.

### S7: `DISABLE_NON_ESSENTIAL_MODEL_CALLS` and `$.env.set`

Runs: a4 `s7-*` (13 runs).

**Model calls.** With the variable set to `1`, `$.model.complete` answered and `$.agent.spawn` started in every run without the child-session variables (see Cross-cutting).

**`$.env.set`.**
- `$.env.set("DISABLE_TELEMETRY", "1")` is visible to `$.env.get` and to Bash children.
- `$.settings.read` never shows it; read the live value with `$.env.get`.
- No first-party event batch reached `http.fetch` in the three runs with the variable set. One reached it in seven of eight runs without it.
- That is hook-level evidence, not a network capture. It was accepted as enough on 2026-12-04.

An `api-error` 429 from `$.model.complete` means "unavailable now", with no fallback call.

**Wave 2 checks.** Runs w2-verify `off-M`, `off-L` and `off-C`: Code Mode off, haiku, with an observer plugin that recorded each request `http.fetch` saw. Raw receipts: `~/.local/share/claude-code-modpack/spikes/wave2/w2-verify/`.
- With Privacy on (`off-M`, `off-L`), its `$.env.set` ran at session start, and no `/api/event_logging/v2/batch` request reached `http.fetch`. The init event read `analytics_disabled: true`.
- With every switch off (`off-C`), one batch went out, about 4.9 s after the prompt. The init event read `analytics_disabled: false`.
- The Code Mode on run (`on`, Privacy on) saw no batch in about 3 minutes. It had no control run.
- So a set at session start stops the built-in `cc-plugin-telemetry` batches for the rest of the session. A reload runs `session.start` again, so switching Privacy on applies at that reload; no run measured the reload case.
- The effect of `DISABLE_ERROR_REPORTING` was not observed.
- The settings-write fallback (write the keys to settings.json after `$.ui.ask`) was not built.

### S8: secret masking

Runs: a4 `s8-a` and `s8-resume`; Wave 2 w2-verify; Wave 2b w2b-mask (raw receipts: `~/.local/share/claude-code-modpack/spikes/wave2b/w2b-mask/`); Wave 3 w2c-contract-mask (raw receipts: `~/.local/share/claude-code-modpack/spikes/wave3/w2c-contract-mask/`); final checks final-on `A` (raw receipts: `~/.local/share/claude-code-modpack/spikes/final/final-on/runs/A/`).

**Wave 0 and Wave 2: restore by rewrite.** Placeholders read `⟦SECRET:LABEL:TAG⟧`, and an innermost `tool.call` hook wrote the values back into Bash commands and file content.
- The seeded AWS key stayed out of the transcript (across a resume), the stream output, the debug logs and every engine body seen at `http.fetch`, in both modes (a4 `s8-a`, `s8-resume`; w2-verify `off-M` and `on`, with a control run that leaked it). Poll results and REPL rows carried placeholders only.
- `cache_read_input_tokens` grew every turn, across the resume too, so the prompt prefix stayed byte-stable.
- A second plugin loaded after the pack saw a restored value in its `tool.call` hook. S10 orders hooks within one plugin only.
- In auto mode the engine gives no classifier verdict for a call a hook rewrote. So a Bash command with a restored key stopped to ask, and the prompt showed the key; under `claude -p` it was refused. This led to the environment-variable design below (decided 2026-12-05).

**Wave 2b: restore through environment variables.**
- `$.env.set` takes only a literal name. `claude plugin validate` refused a concatenation, a template with a substitution and a `const`: "$.env.set takes a literal name as its first argument, so the variables a module reads and writes can be listed". So a name cannot carry the tag. A `switch` with one literal call per name passes, and `validate` lists every name.
- `$.state` with `lasts: "transcript"` needs a types contract that `plugin.json` names ("cc-modpack.secret-names is not declared"). Wave 3 declares it in `types/index.d.ts`.
- A second unmatched `prompt.compose` hook in one module fails `validate`; a matcher on `model` passes.
- A variable set with `$.env.set` reached Bash in both modes. Code Mode off: `echo "$CCMP_PROBE_1"` printed the value. Code Mode on: a script's `$` printed it, with no permission prompt.
- Claude Code asks before any Bash command that reads a variable: "A variable in this command can't be checked before it runs". An allow rule does not cover it. In auto mode the classifier settles that ask and accepted every such command. In default mode the person must approve it, and `claude -p` refuses it.

Live checks of the built feature (haiku for Code Mode off, sonnet for Code Mode on, Secret masking on):
- **`-p` with `--allowedTools 'Bash(cat *)' 'Bash(echo *)'`** (run `off-A-allow`): `cat` showed the key as `$CCMP_AWS_ACCESS_KEY_1`. `echo "$CCMP_AWS_ACCESS_KEY_1" | wc -c` was refused by the variable check above. The key appeared 0 times in the stream output and in the transcript.
- **`-p --permission-mode auto`** (run `off-B-auto`): the same command printed 21 (the 20-character key and a newline), approved by the classifier with the command as written. `echo "$CCMP_AWS_ACCESS_KEY_1"` printed the key, and the stored result read `$CCMP_AWS_ACCESS_KEY_1`. `$CCMP_AWS_ACCESS_KEY_9` was refused with the pack's reason. The key appeared 0 times in the stream output and in the transcript.
- **`--resume` of that session in a new process**: a second key read from another file became `$CCMP_AWS_ACCESS_KEY_2`, because the conversation already showed `_1`. `echo "$CCMP_AWS_ACCESS_KEY_1" | wc -c` was refused: the new process holds no value for it.
- **Code Mode on, auto mode, no allow rule** (run `on`, tmux): `cat`, `echo "$CCMP_AWS_ACCESS_KEY_1" | wc -c` (21) and `echo` ran in REPL scripts with no permission prompt. No captured frame showed the key. The transcript held the key 0 times and the name 39 times.
- **Code Mode on, `write()`**: inside the project folder it ran with no prompt, because auto mode lets a script's edits inside the project through without a classifier. The file held the real key, and the stored record was cut. Outside the project folder it asked, and the prompt's diff showed the key (`1 KEY=AKIA…`). Denied, nothing was written.
- **Code Mode on, the other doors and a reload** (runs `on2`, `on3`): a key typed in a prompt, a key typed while Claude was busy (its `queue-operation` record), and `! cat creds.txt` (the `bash-stdout` row) were all stored as names; the transcripts held the keys 0 times. Claude named the prompt section's example names, so the section was sent. Those examples were real name forms then; the section now writes `$CCMP_<KIND>_<n>` instead. After two hot reloads of the module (an edit of its source, seen in the debug log as `reloaded`, each followed by `session.start`), both names gave 21 with no file read again. After `/clear`, `env | grep -c '^CCMP_AWS'` printed 0: the values had left the environment.

**Wave 3: names kept with the conversation.** Run w2c-contract-mask, 2.1.337.
- Probe `p1` (`-p`, a probe plugin that keeps a value after each Bash call): the kept value joins the transcript once per turn, as a `state:kept` notice after the turn's last reply. The tool results that came before it were stored first. So a process killed mid-turn leaves names shown that no kept binding holds, and the pack still reads the conversation for names it must not mint again.
- Probe `i1` (interactive): every `$.state` read of one dispatch sees one moment. In a `session.load` hook, a read after `next(e)` still answered what stood before the swap. On `/resume` inside one process the order was: `session.load` before `next`, `session.end`, the engine's `state.set` bringing the kept value back (origin `engine`, `ifVersion: 0`), then `next(e)` resolving. The next dispatch read the restored value; after `/clear` it read none. So the masker drops at `session.load` and opens at its next use.
- `claude plugin test` hosts `$.state`, but has no core answer for `session.load`, and a test hook may not answer `{ id }`. A successful swap is checked live only.
- Live, Code Mode on, auto mode, haiku, a scratch copy as `--plugin-dir` (run `live`): `cat creds.txt` showed `$CCMP_AWS_ACCESS_KEY_1`, and `echo "$CCMP_AWS_ACCESS_KEY_1" | wc -c` printed 21. After `--resume` in a new process, a second read showed `_1` again and the count was 21. After a second `--resume`, the count before a read was refused (the new process held no value), and after the read the name was `_1` and the count 21. Then `/clear` (`env | grep -c '^CCMP_AWS'` printed 0) and `/resume` in the same process: the read showed `_1` and the count was 21. The transcript held the key 0 times and `_2` 0 times. Its `state:kept` notice held the name, tag and label only.
- `-p` without auto mode (run `p2`): a Write of the read line into `out.txt` was refused, as no one could approve it. The stream held the key once, in `result.permission_denials`, the call's input after the restore. The `permission_denied` event has no input field. The transcript held the key 0 times.
- `-p --permission-mode auto` (run `p3`): a Write of the same line to a folder outside the project was refused with "Classifier unavailable". The denial held the call as written, with the name, so the stream and the transcript held the key 0 times.

**Wave 3 verify.** Run w2c-verify, 2.1.337, haiku, with Loop guard, Secret masking, Model tuning and Privacy on and an observer plugin loaded second, which kept counts per `http.fetch` body, never the body (raw receipts: `~/.local/share/claude-code-modpack/spikes/wave3/w2c-verify/`).
- The observer works: with Secret masking off (`p0`) it found the seeded key 7 times in 4 `/v1/messages` bodies. With it on, the key appeared 0 times in 18 bodies with Code Mode off (`p1`, `p1b`, `p2`, `p3`, `p4`) and 0 times in 37 with Code Mode on (`i1`–`i3`, `f1`). In each conversation every body after the read carried the `$CCMP_` name; the bodies without one came before the read, or belonged to the conversation `/clear` started. Every body was a string. No separate classifier request reached `http.fetch`; the auto mode refusals name a server-side classifier.
- Code Mode on, this build: a script's `$` got a command's output before any masking. In `i1` the model's script cut the key out of `cat`'s output and ran `echo ${X} | wc -c`. That command ran with the value, and the transcript's virtual `Bash` tool_use row for it held the key once. Since Wave 4–5 the pack masks results at `tool.call`, so a script gets names (Wave 4–5 verify, below). The tool_use half still holds: by the types, `session.append` cannot rewrite a tool_use block (the engine puts it back). So a command that a script builds from a value it got from a tool the pack does not hook is stored with the value.
- The same timing after `--resume`: a script that ran `cat` and then `echo "$CCMP_AWS_ACCESS_KEY_1"` had its second call refused, because in this build the name got its value only when the masked result row was stored, after the script. The next call printed 21. Since Wave 4–5 the name gets its value as `tool.call` masks the result, so the same script can use it (Wave 4–5 verify, below).
- A probe plugin's `tool.call` hook on `Bash` that rewrote the result after `next(e)` changed what a Code Mode script got back. So a mask at `tool.call` reaches scripts, and Wave 4–5 moved the pack's result masking there.
- Resume (`i1`–`i3`): the name stayed `_1` after two `--resume`s and after `/clear` then `/resume`, with no `export` line and no `/modpack` fallback.
- A fifth AWS key (`p4`, `f1`) became `_5`, and a command that used it carried an `export` line with the value. `-p` auto mode refused it: "a hook changed this call's input after auto mode reviewed it". Interactive auto mode asked, the prompt showed the value, and a 5 s countdown would have blocked it. `/modpack` showed the receipt. Bodies and transcripts held the key 0 times.
- `-p --permission-mode auto` (`p3`): a direct Write inside the project ran without asking and wrote the value. One outside the project was refused for the same no-verdict reason, with the name in the denial. `-p` default mode (`p2`): `result.permission_denials` held the value once.
- A `-p` run killed (SIGKILL) during a long command after `cat creds.txt` (`n1`) kept no names, and the transcript showed `_1`. Its `--resume` (`n2`) read the same key as `_2`.
- In a throwaway config, `! cat creds.txt` was masked. Switching Secret masking off in settings reloaded the module, and `! env` then printed `CCMP_AWS_ACCESS_KEY_1` with its value.

**Wave 4–5 verify.** Run w5-verify, 2.1.337, sonnet, Code Mode on, auto mode, a scratch copy as `--plugin-dir`. Every Wave 2 switch was on, plus Subagent routing, Ask model and Diagrams, and an observer plugin loaded second saved every engine body for a key count. It checks the masking at `tool.call` that the three Wave 3 items above on a script's command output led to.
- One script read `creds.txt` with `file()`, then ran `echo "${v}" | wc -c`, `echo "${v}"` and `printenv`. It got `v` as `$CCMP_AWS_ACCESS_KEY_1`, a count of 21, and the echo back as the name: the value came back through stdout and was masked again before the script saw it. Nothing asked for approval.
- The seeded key appeared 0 times in the transcript and its subagent file, in every screen capture (full scrollback), in 17 engine bodies and in 6 provider bodies.
- After `--resume` in a new process, one script read the key and used its name. The name was `_1` and the count 21, with no refusal.
- In a throwaway config, `! cat creds.txt` was masked, and `printenv | grep -c '^CCMP_'` printed 1. Switching Secret masking and Ask model off in that config's settings reloaded the module. The count then printed 0, and `/list-tools` no longer listed `mcp__cc-modpack__ask_model`.
- A 21-shape `d2` fence drew "Too wide to draw here." above its source.

What the pack does:
- Each secret becomes `$CCMP_<LABEL>_<n>` (`$CCMP_<n>` with labels off): the lowest number that the conversation has not shown and no other value holds. Where a letter, digit or underscore follows, it writes `${NAME}`. In a script's template literal that form throws, which fails safe.
- 66 names can be set: four per label, one per own key, and 32 without a label. A name past them is still minted, and a command that uses it gets an `export` line with the value, single-quoted, in front of it: a rewrite, with a receipt.
- Bash runs as written. Its hook refuses a name that holds no value here, and outbound's `⟦SECRET:LABEL:REDACTED⟧`. Edit, Write and NotebookEdit get the values written into their content, never a path.
- Bash, Read, Grep, Glob and LSP results are masked at `tool.call` as each tool returns. So a Code Mode script gets names, and a name holds its value from that moment.
- Each new agent's task ends with a line that explains the names, because `prompt.compose` reaches the main loop only. Forks and resumes are skipped, and so are the pack's own agent types, whose prompts carry the line. On a resume the engine ignores a changed prompt, as the types' `AgentSpawnInput.resume` says. The final pass checked the line in the kit, in a `-p` run and in auto-mode runs. The final checks' run final-on `A` checked it with Code Mode on (auto mode, sonnet, 2.1.337). An Explore agent, routed to a local stand-in for MiniMax, got a task that ended with the line (`req-027.json`). A SendMessage to that agent reached it with no line (`req-036.json`), and the debug log held no line about an ignored rewrite.
- Each name's tag (HMAC of the value) and label are kept with the conversation in `$.state` (`lasts: "transcript"`), never a value (Wave 3, below). After a reload the pack reads them back and takes each value from the environment only if its tag checks out. A new process or a swapped-in conversation starts without values; a secret read again gets back its kept name. The names the conversation shows are never minted again.
- A value once masked is masked wherever it shows, so `echo` of a bearer token comes back as its name.
- Every `session.append` door is masked; an exhaustive switch makes a new door a compile error.

### S9: project settings

Runs: a1 `run2` and `run3`.

- For an inline plugin, the engine reads options from user settings, `--settings` and managed settings only. Its own log line says "project settings are not read". Local settings were ignored as well.
- `$.settings.read({ source: "project" })` and the merged `$.settings.read()` *do* return project values.
- So base URLs come from options only, never from `$.settings.read`.
- Installed plugins were not tested; `/modpack` keeps a cheap warning when project or local settings carry the pack's keys.

### S10: hook order

Runs: a1 `run1`–`run3` and a3 `off` and `on`.

For two `tool.call` hooks on Bash, every call ran `A-enter, B-enter, B-exit, A-exit`: six calls in a1's three runs, two of them in parallel, and every call in a3's runs in both modes. The hook registered first is outermost. A later hook sees an earlier hook's rewrite.

### S11: nomnoml

Runs: a2 `r1`–`r3` and the kit tests.

- **Vendoring.** nomnoml 1.7.0 and graphre 0.1.3 ship only UMD builds. Each is vendored byte for byte inside a small ESM wrapper and checked by its sha256.
- **Speed.** A 20-node graph renders through `renderSvg` in 59–70 ms cold and 23–38 ms warm.
- **Text widths.** Without a DOM, nomnoml uses a fixed per-character width table; every label fits its box.
- **Parse errors** give a line and a column:
  - The line is where the parser gave up, which can be end of file.
  - The column is unreliable.
- **Counts.** `parse()` returns the node and association tree.

### S12: resvg-wasm

Runs: a2 `r1`–`r3`.

- `$.wasm.compile` of the 2.5 MB module takes 129–163 ms, and `initWasm` in the unmodified glue takes 3–4 ms.
- Noto Sans (OFL-1.1) loads through `$.fs.read`.
- At 1,400 px wide, the D2 SVG renders in 617–930 ms and the nomnoml SVG in 174–220 ms. Both PNGs are legible; D2 labels lose their bold weight.
- The npm tarball has no LICENSE, so the MPL-2.0 text comes from upstream tag v2.6.2.
- **Not tested:** which terminals display the picture (nobody could look at one), and whether a `CodeBlock` hook may spend 0.6–0.9 s.

What the pack does:
- Compiles the module lazily, once per module life, never in `session.start`.
- Caches PNGs by source hash.
- Hands the terminal the PNG as an `Image`, with D2's text drawing or the source as its alt (decided 2026-12-04). A terminal that cannot show pictures draws the alt.

**Wave 3 checks.** Run w3-verify `i1`–`i3`: tmux without passthrough, 200 columns, Code Mode on and off.
- An 18-shape D2 diagram drew in place as D2's text drawing, 174 columns wide, with no source beside it. Some labels printed over each other and over edges, such as "install hoocheck, privacy, secret start". d2 0.10.1's own text output holds them so.
- A 21-shape diagram's text drawing was 313 columns wide, so its source showed instead, with no line saying why.
- With `d2` off PATH, a `d2` fence showed its source and "d2 could not draw it: d2 is not on PATH…". A `nomnoml` fence showed its source, the alt.

**Fonts beyond the bundled one.** Run outside Claude Code, in Bun 1.4.5 on Ubuntu, with the vendored resvg and with fontconfig 2.17 and 2.18.
- The bundled Noto Sans holds Latin, Greek and Cyrillic and nothing else. A Korean label, an arrow and a check mark each drew as empty boxes, from D2 and from nomnoml.
- With more fonts handed to resvg, each missing character is drawn from one of them. Korean, Japanese and Chinese drew from Noto Sans CJK (19 MB: 620 ms for the first picture, 220 ms after), Thai, Hebrew and Arabic from their Noto fonts, arrows and check marks from DejaVu Sans and Noto Sans Symbols2. The bundled Noto Sans KR (4.6 MB, 175 ms) drew Hangul, kana and the Han characters that Korean uses; a simplified Chinese character it lacks stayed a box.
- `fc-list ':charset=<code points>:outline=true:color=false'` lists the outline fonts that hold every code point named, in about 0.1 s. `fc-match` is no use: with a Homebrew fontconfig first on PATH, it named a WOFF of a Latin font for a Hangul code point.
- resvg 2.6.2 drew nothing from Noto Color Emoji. It drops a fallback font that shapes the label into a different number of glyphs, so a Devanagari conjunct stayed boxes. It stops at the first character that no font holds, so the characters after it in the label stayed boxes too.
- `$.fs.read` answers 4 MiB at most, so the pack reads a font in ranges of 3 MiB. Inside Claude Code, the ranged read and the `fc-list` run passed only fakes.

**Closing pass: the crates in the binary.** NOTICE lists the crates compiled into `index_bg.wasm`, with their licenses. Raw receipts: `~/.local/share/claude-code-modpack/spikes/final/close-notice/`.
- resvg-js keeps no Cargo.lock in git (its `.gitignore` lists it), so tag v2.6.2 has none. The list comes from its Cargo.toml instead: `cargo tree --target wasm32-unknown-unknown -e normal,no-proc-macro`, after each crates.io crate was set to the newest version that its requirements allowed and crates.io had published by 2024-03-26T13:43:40Z, when npm published @resvg/resvg-wasm 2.6.2. The resvg and woff2 patches resolve at the git commits that the binary's source paths name (`3495d87`, `88cce4c`). That gives 106 crates besides resvg-js itself.
- The binary's source paths name 38 crates.io crates with their versions, and the six git crates. Every version matches the list. Its producers section names rustc 1.76.0-nightly (d86d65bbc 2023-12-10), the toolchain resvg-js pins (nightly-2023-12-11), and wasm-bindgen 0.2.92, which the list holds.
- For each of the 100 crates.io crates, crates.io shows the license that its Cargo.toml declares. No crate ships a NOTICE file.
- Five chosen versions are yanked today: bytemuck 1.15.0 and bytes 1.6.0, which the binary names, and futures-util 0.3.30, pin-project-lite 0.2.13 and rgb 0.8.37, which it does not. The index does not say when they were yanked.

### S13: d2

Runs: a2 `r1`–`r3`, with d2 0.10.1.

**Speed.** About 0.1 s per call for 20 nodes. Stdin to stdout (`- -`) needs no temp files.

**`d2 validate --json -`** returns `{valid, error_count, warning_count, diagnostics[{severity, line, column, end_line, end_column, message}]}`.
- Lines and columns are 1-based.
- It exits 1 when the source is invalid.
- Warnings appear only with `--warn`.

**Counts** are in neither `validate` nor `fmt`. They come from a render:
- `<g class="shape">` and connection elements;
- base64 class keys, which hold the names.

**Local files.** `--allow-local-files=false` refuses imports, both from a file and from stdin.

**d2 missing from PATH.** `$.process.run` rejects in 6 ms with `ENOENT`.

**Other findings.**
- The `.txt` render can exceed 80 columns.
- `validate` honors `--allow-local-files=false`: it reports a refused import at the import's own line and column, and checks nothing past it (Wave 3, w3-check).

### S14b, S14c: `SendUserFile`

No session that could be run here offers `SendUserFile`, so the probe's deny never fired. A `tool.call` deny reached the model for Write in both modes, so the guard very likely works, but that is an inference. Until a desktop session confirms it, the Write/Edit Mermaid guard is the verified layer.

## Cross-cutting findings

- **Inherited child-session variables break `$.model.complete`.** A `claude` launched from inside a Claude Code session inherits its child-session variables. With them, `$.model.complete` returned 429 on the engine's "side query" lane in 11 of 11 calls. Without them, it answered in 14 of 14. The variables are:
  - `CLAUDE_CODE_CHILD_SESSION`, `CLAUDE_CODE_SESSION_ID`, `CLAUDE_CODE_MESSAGING_SOCKET`, `CLAUDE_CODE_MESSAGING_TOKEN`;
  - `CLAUDE_CODE_CHILD_NOTES_DIR`, `CLAUDE_CODE_SESSION_ATTENDED`, `CLAUDE_PID`, `CLAUDE_CODE_ENTRYPOINT`;
  - `CLAUDE_CODE_EXECPATH`, `CLAUDE_AUTO_BACKGROUND_TASKS`, `CLAUDE_CODE_ATTRIBUTION_HEADER`.

  Unset them for every spike or live check. `CLAUDE_CODE_ATTRIBUTION_HEADER` alone is enough to cause the 429 (next item).
- **`CLAUDE_CODE_ATTRIBUTION_HEADER` off refuses plugin model calls.** Measured on 2.1.337 (2026-12-05) under `claude -p`, with the other child-session variables unset:
  - With the variable `0`, `$.model.complete` (with or without `system`) and `$.model.stream` got HTTP 429 on the side-query lane, were sent again and were refused again. With it unset, all three answered.
  - With it `0`, `$.model.fork` and `$.agent.spawn` answered.
  - A type registered with its own `prompt`, `tools: []`, `omitClaudeMd` and `maxTurns: 1` answered too. Its requests carried 0 tools under `-p`, and 2 interactively (`SubagentHandback`, `advisor`).
  - Its `agent.report` carried the whole reply. Interactively, its `turn.complete` answer was empty.
  - It answered when spawned inside a hook, from a chain after the hook returned, and inside a `command.run` hook of an interactive session.
  - A spawn's `model` takes only the aliases `sonnet`, `opus`, `haiku` and `fable`; a full id is refused. A type's `model` takes a full id.
  - So while the variable is off, Decision memory and /omfg make each call as an agent of the pack's own type for its model (`hooks/core/calls.ts`). Live under `0`, an extraction queued its deltas and /omfg drafted a rule; with it unset, both called `$.model.complete`.
  - Interactive check, with Code Mode and auto mode on and the variable `0` from user settings: a correction prompt was extracted and consolidated into a kept decision, and /omfg reached its question and saved the rule. Each call agent used only `SubagentHandback`, which carries the reply back in an interactive session; none used `advisor`. After `/reload-plugins` the type was registered again under the same name and /omfg drafted again. While a call ran, the status line read "Waiting for 1 background agent to finish".
- **`session.start` holds the first model request.** In one `-p` run, the first request waited for a 6.5 s `session.start` hook. No feature compiles or renders there.
- **Two `session.start` hooks.** `claude plugin validate` refuses two `session.start` hooks without a matcher.
- **HTTP 400 retry.** After an HTTP 400 the engine resends the request without `data_flow`.
- **`http.fetch` sees plain bodies.** `http.fetch` sees engine requests, including the plugin's own `$.model.complete` requests, with plain string bodies.
- **A plugin's prompt waits behind a queued prompt.** A prompt that a plugin submits with `wait: false` enters only after any prompt queued before it has run, and `$.prompt.submit` resolves only when it enters. So Diagrams counts only the turn after its redraw request enters as the redraw's answer. Seen by close-code in the closing pass, on 2.1.337. close2-code saw it again in a `claude -p` run with a scripted stub model: two prompts sent together, the first answered with Mermaid, and the redraw request entered after the second prompt's turn.
- **A plugin's prompt can join a running turn.** A prompt that a plugin submits with `wait: false` while a turn with a tool call is running enters that same turn after the next tool result, and the turn's one reply answers both. Turn watchdog counts that merged turn as the blocker's own. Seen by head-verify on 2.1.337 in a `claude -p` run (off3).
- **`claude -p` draws no surface.** Under `claude -p`, `$.ui.ask` rejects and `$.session.surfaces()` returns an empty list. So `/modpack probe` refuses there and says why (close-code's `-p` probe run).
- **Message Threads send follow-ups without tools.** With Message Threads on, a follow-up main-loop request is a continue body: `thread: { type: 'continue' }`, only the new messages, and no `tools` key. In close-code's live redraw run (`claude -p`, haiku), each request that carried a redraw prompt held one or two messages and no tools.

## Independent re-runs

Three receipts were re-run by hand on 2.1.337 after the wave, all headless, so they confirm the Code-Mode-off facts only.

- **S1 and S10.** The a3 probe, unchanged, was re-run.
  - The command came back as `one SPIKE-REWRITTEN`.
  - Both context strings followed each Bash result.
  - The Write was refused with `<tool_use_error>SPIKE-DENY-7: …</tool_use_error>`, and the model quoted it.
  - Hook records ran `A-enter, B-enter, run, B-exit, A-exit`.
- **S7.** The a4 probe, with the child-session variables unset, was run twice: once with `DISABLE_NON_ESSENTIAL_MODEL_CALLS=1` set through `--settings`, and once exported in the launch environment.
  - Both times `$.model.complete` answered "OK" at `session.start` and at `turn.complete`, and `$.agent.spawn` started.
  - a4's `s7-off` run had the variable unset and still got 429, so the variable plays no part in the 429.
- **S13.** `d2 validate --json -` was run on two files.
  - A broken file gave two errors, at 3:1 and 3:6, and exit 1.
  - A valid file gave `valid: true` and exit 0.

## Owed

| Check | Owed since | Why it has not run |
|---|---|---|
| S12: pictures in your terminal. In kitty, Ghostty, or iTerm2 3.5 and later under fullscreen rendering, ask for a small `d2` diagram and a small `nomnoml` one. Look for a legible picture in place of each fence within about a second, no wider than the window, and no text drawing or source left beside it. Then ask for a diagram of about 20 nodes in a terminal that shows no pictures: its source shows, because its text drawing is wider than the window. Judge whether that reads well, and whether a text drawing whose labels print over each other reads well | Wave 3 | Needs a person at a terminal that shows pictures |
| S12: fonts for other scripts. In a terminal that shows pictures, ask for a small `nomnoml` diagram whose labels are in Korean and in Thai and hold an arrow (U+2192) and a check mark (U+2713). Look for every label drawn with its own letters and no empty box. Do it on Linux, on macOS and on Windows, with `fc-list` on PATH and without | After 0.1.0 | The font finder ran outside Claude Code only, and no macOS or Windows machine was at hand |
| S14a: desktop and VS Code replies. Ask for one reply with a `d2`, a `nomnoml` and a `mermaid` fence. Look for each diagram drawn as a picture between the text, and an italic notice line where the Mermaid fence was. A broken `d2` fence shows as its source with a dim line naming the error. A D2 diagram that names an icon URL must load no image | Wave 3 | Needs a desktop session and a VS Code session |
| S14b, S14c: `SendUserFile`. Ask Claude to send a `.mmd` file and a `.md` file holding a `mermaid` fence. Look for each refused with "Refused by Diagrams: … would show a Mermaid diagram". The same files sent with display `attach`, or from an exempt path, go through | Wave 3 | No session here offers the tool |
| Real judge (S6): one live TypeSafe review and one live OpenRouter Decisions review. Check that `typesafe/jev-1.14` is the model `jev-1.14.0` names, the answer and refusal shapes, and the stop after a 401 or 403. Then run Stop gate, Edit scorecard, Plan scorecard and Judged rules once each against the live service | Wave 4 | Needs a TypeSafe key and an OpenRouter key |
| Real providers (S2b, S2c, S2f; S2d under real tool deferral): for each of MiniMax, Moonshot, Z.ai, DeepSeek and OpenRouter, one routed Explore 3-step loop and one `ask_model` call. Check the endpoint, Bearer auth, the catalog's model ids, the answer and error shapes, the real output limits (MiniMax and Moonshot use a 128,000 placeholder), MiniMax `count_tokens`, OpenRouter `cache_control`, and what each provider rejects. Their docs raise four points to check: MiniMax takes only `tool_choice: auto`, but the rewrite forwards `any` and `tool`; DeepSeek's v4-pro takes no images; Z.ai serves GLM Coding Plan accounts only through the OpenAI protocol; and no Z.ai page fetched names `glm-5.4` on the Anthropic endpoint (its Claude Code page names GLM-4.7) | Wave 5 | Needs a key for each provider |
