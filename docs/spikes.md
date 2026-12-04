# Wave 0 spikes

Each spike answers one question that the mod API types leave open. Every spike ran in a scratch copy outside all git worktrees, loaded with `claude --plugin-dir`. The runs used Claude Code 2.1.336 and 2.1.337, because the CLI updated itself partway through.

- **Code Mode off** ran headless (`claude -p`). Code Mode never turns on in that mode.
- **Code Mode on** ran as an interactive session driven through tmux.

Model spend for the whole wave was about $0.50.

The raw receipts stay on the machine that ran them and are not in this repository, because they hold session ids and local paths. Raw receipts here means hook records, stream-json output and debug logs. Each finding below names the run it comes from.

## Summary

| # | Question | Verdict | What the pack does |
|---|---|---|---|
| S1 | Do script calls raise the tool hooks, and do rewrite, deny and `context` reach the model? | pass for Bash, Write and Edit, and for a refusal the script catches | Advisory text goes through `tool.call`'s `context`, never through `tool.run`'s |
| S2a | Does a non-Claude model id set at `agent.spawn` reach the request body? | pass | The routing mark is the route's model id |
| S2b, S2c, S2f | Does a tag survive, does SSE stream live, and do five providers finish a tool loop? | not run: needs provider keys | Owed before Wave 5 |
| S2d | One real body for the allowlist | partial | The allowlist below. No `tool_reference` block was seen on the wire |
| S2e | Is a body over 4 MiB visible to the hook? | pass | No context cap for routed agents |
| S3 | Can a `turn.step` abort-and-retry carry a reminder? | fail | The plan's fallback: prose rules do not interrupt |
| S4a–c | `/config` rows, `config.describe` relabel and hide, `config.set` deny | pass | One labelled row per field; settings hide while their switch is off |
| S4d | `/plugin configure` sets a secret | pass | Keys go to the credentials store. The dialog skips `config.set`, so `parse` still checks what it saves |
| S4e | Does a switch-off reload remove the feature's parts? | pass with a fallback | Hooks, commands and agent types go; a tool stays, and a core `tool.list` hook removes it |
| S4f | Do about 50 `userConfig` fields load? | pass | The field shape below |
| S5 | Vendored Valibot and re2js under strict `tsc` | pass | `declaration: true` and `skipLibCheck: true` |
| S6 | OpenRouter Decisions | not run: needs a key | Owed before Wave 4 |
| S7 | Does `DISABLE_NON_ESSENTIAL_MODEL_CALLS` refuse the plugin's model calls? Is `$.env.set` visible? | partial | The variable refuses nothing. Hook-level evidence was accepted on 2026-12-04, so no network capture runs |
| S8 | Secret masking | pass in both modes, REPL and Poll rows included | Masks rows at five `session.append` doors and restores values at `tool.call`, innermost of the pack's hooks |
| S9 | Can project settings set plugin options? | pass | Options never come from project or local settings |
| S10 | Hook order within one plugin | pass | The first registered hook is outermost, so the unmask hook is registered last |
| S11 | Does nomnoml run in the mod environment? | pass | Runs in-process, with no bun or node fallback |
| S12 | resvg-wasm SVG to PNG, and which terminals show it | partial | PNG works, but terminal display is unverified, so ASCII or source is the default |
| S13 | d2 through `$.process.run` | pass | Stdin, with `d2 validate --json` for `check_diagram` |
| S14a | Desktop `AssistantMessage` drawn as `Svg` | not run: no desktop session | The plan's fallback |
| S14b, S14c | `SendUserFile` guard | blocked: no session offered the tool | The Write/Edit guard is the verified layer |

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
- `config.describe` hides the settings of off features.
- `config.set` refuses bad values with a reason.
- The always-on core removes the tools of switched-off features in a `tool.list` hook. Agent types and commands need nothing: a reload drops them.

### S4d: `/plugin configure`

Run in Wave 1 verification, in a throwaway `CLAUDE_CONFIG_DIR` with a fake key. Receipts: `wave1/w1-verify/caps/44` to `51`.

- With `--plugin-dir` the plugin id is `cc-modpack@inline`. One dialog lists all 68 fields, keys last.
- A saved key goes to the config folder's `.credentials.json`, never to `settings.json`. The real `~/.claude/.credentials.json` was checked with `stat` only, and its mtime did not change.
- Saving reloads the module. `/modpack` then shows the key as set, and the debug log holds no copy of it.
- The dialog does not run `config.set`. It saved `http://bad.example` as the judge base URL; `parse` fell back to the default and `/modpack` listed the problem.
- The dialog writes every boolean and choice value, defaults included, into user settings, and draws text and number defaults blank.

What the pack does: the README sends people to `/plugin configure` for keys only, and `parse` never trusts a value because it was saved.

### S4f: `userConfig` shape

Runs: a1 `run1` and the `validate` and `plugin test` logs.

`userConfig.<key>` takes these fields:
- `type`: `string`, `number`, `boolean`, `directory` or `file`;
- `title`, which is required;
- `description` and `default`;
- optional `sensitive: true`;
- optional `options: string[]`, for strings only; the default must be one of the options.

So a choice row is a string with `options`, a text row is a plain string, a number row is a number, and a switch is a boolean.

Fifty fields with defaults pass `claude plugin validate`, and `register` received all fifty. Three cautions:
- Sensitive values arrive as plain values.
- `validate` does not catch a string default on a number field.
- In `claude plugin test`, `test(name, { options }, body)` overrides reach `register`, but a test must install `mock.env(on, vars)` or hook `env.get`. Without that, every hook that reads `$.env` is skipped.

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

The pack's own plan for privacy stands: write the keys to settings.json after `$.ui.ask`, effective at the next start. An `api-error` 429 from `$.model.complete` means "unavailable now", with no fallback call.

### S8: secret masking

Runs: a4 `s8-a` and `s8-resume`.

- A `session.append` hook masked tool-result rows, and an innermost `tool.call` hook unmasked placeholders. Together they kept a seeded AWS key out of:
  - the transcript, across a resume (0 occurrences, 14 placeholders);
  - the stream output and both debug logs;
  - every engine body seen at `http.fetch`.
- An `echo` of the placeholder ran with the real value, while the stored call kept the placeholder.
- `cache_read_input_tokens` grew every turn: 31,579, then 36,404 and 36,567, and 36,744 after the resume. So the prompt prefix stayed byte-stable across the resume.

**Wave 2 checks.** The built feature ran with every Wave 2 switch on.
- **Code Mode off** (run w2-verify `off-M`, haiku): a fake AWS key read with `cat` showed only as its placeholder. `echo '<placeholder>' | tee` wrote the real key to the file, and its output came back masked. A made-up placeholder was refused with the reason. The key appeared 0 times in the stream output, 0 times in the transcript, and in none of the request bodies an `http.fetch` observer saw. A control run with every switch off showed the key 4 times in the stream output and 3 times in the transcript, and sent it in one request body.
- **Code Mode on** (run w2-verify `on`, sonnet): the same steps through REPL scripts, plus `edit()` with a placeholder and a script that logged the secret file after 40 s, read back with Poll. The transcript held the key 0 times and placeholders 41 times. The Poll result that carried the late log held the placeholder, and so did the inner Bash rows. No request body held the key. In the builder's run w2-mask `on`, 4 of its 7 `poll_events` attachments carried script output with placeholders, and none held the key.
- **Order across plugins.** A second plugin, loaded after the pack, ran its `tool.call` hook inside the pack's hooks, and saw the restored key in both modes. S10 orders hooks within one plugin only.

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
- Ships the fallback (D2's `.txt`, the nomnoml source) as the terminal default until a person confirms a picture in a terminal.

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
- **Not tested:** whether `validate` honors `--allow-local-files=false`.

### S14b, S14c: `SendUserFile`

No session that could be run here offers `SendUserFile`, so the probe's deny never fired. A `tool.call` deny reached the model for Write in both modes, so the guard very likely works, but that is an inference. Until a desktop session confirms it, the Write/Edit Mermaid guard is the verified layer.

## Cross-cutting findings

- **Inherited child-session variables break `$.model.complete`.** A `claude` launched from inside a Claude Code session inherits its child-session variables. With them, `$.model.complete` returned 429 on the engine's "side query" lane in 11 of 11 calls. Without them, it answered in 14 of 14. The variables are:
  - `CLAUDE_CODE_CHILD_SESSION`, `CLAUDE_CODE_SESSION_ID`, `CLAUDE_CODE_MESSAGING_SOCKET`, `CLAUDE_CODE_MESSAGING_TOKEN`;
  - `CLAUDE_CODE_CHILD_NOTES_DIR`, `CLAUDE_CODE_SESSION_ATTENDED`, `CLAUDE_PID`, `CLAUDE_CODE_ENTRYPOINT`;
  - `CLAUDE_CODE_EXECPATH`, `CLAUDE_AUTO_BACKGROUND_TASKS`, `CLAUDE_CODE_ATTRIBUTION_HEADER`.

  Unset them for every spike or live check.
- **`session.start` holds the first model request.** In one `-p` run, the first request waited for a 6.5 s `session.start` hook. No feature compiles or renders there.
- **Two `session.start` hooks.** `claude plugin validate` refuses two `session.start` hooks without a matcher.
- **HTTP 400 retry.** After an HTTP 400 the engine resends the request without `data_flow`.
- **`http.fetch` sees plain bodies.** `http.fetch` sees engine requests, including the plugin's own `$.model.complete` requests, with plain string bodies.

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

| Check | Needed by | Why it has not run |
|---|---|---|
| S12 terminal display, S14a, S14b, S14c | Wave 3 | Needs a person looking at the terminal, and a desktop session |
| S6 | Wave 4 | Needs an OpenRouter key |
| S2b, S2c, S2f; S2d under real tool deferral | Wave 5 | Needs provider keys |
