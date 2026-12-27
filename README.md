<p align="center">
  <img src=".claude-plugin/icon.png" alt="The cc-modpack logo: nine rings in a grid, the first one filled" width="120">
</p>

<h1 align="center">Claude Code Modpack</h1>

<p align="center">One plugin for Claude Code. Every feature is a switch in <code>/config</code>.</p>

<p align="center">
  <a href="LICENSE"><img src="https://img.shields.io/github/license/gosuda/claude-code-modpack?style=flat-square" alt="License: Apache-2.0"></a>
</p>

<p align="center"><em>Unofficial; not affiliated with Anthropic.</em></p>

Claude Code Modpack (`cc-modpack`) adds 17 features to Claude Code: judge reviews, rule files, subagents on external models, secret masking, a loop guard, diagrams and privacy settings. Each feature is an on/off row in Claude Code's own `/config` menu, and `/modpack` shows what runs and what each feature fell back on. The pack brings the useful parts of oh-my-pi (omp), omp2, dstack-reflector and omp-plugin-dynamic-system-prompt into Claude Code itself. It leaves out reused OAuth tokens and spoofed client identities, which risk your accounts, and it never polls a usage or quota endpoint.

- **17 switches, all off.** `plugin.json` declares 17 feature switches, and each is off until you turn it on. Features that send text off your machine or cost money wait for your opt-in.
- **One menu.** Each switch and its settings are `/config` rows. A value the pack cannot use is refused there, with the reason.
- **One way out.** Every text a feature sends passes one outbound gate, which replaces the pack's keys and known key formats with a `REDACTED` marker.
- **No borrowed identity.** A request to the judge or a provider carries the key you set, never Claude Code's credentials, and the user-agent `cc-modpack/0.4.1`.
- **Checked.** `scripts/verify.sh` passes 617 tests in 27 files on Claude Code 2.1.337. [docs/spikes.md](docs/spikes.md) records each Claude Code behaviour the pack relies on, and each check still owed.

```text
/config      # type cc-modpack, select "Diagrams · cc-modpack", press Space, then Esc
             # Set Diagrams (cc-modpack) to on
/modpack     # cc-modpack: Features
             #   …
             #   Diagrams          on
             #   Diagram check     off
             # Keys (values are never shown)
             #   typesafe_key    not set
```

Contents: [Install](#install) · [Quick start](#quick-start) · [Features](#features) · [Usage](#usage) · [Keys](#keys) · [The pack's own rule](#the-packs-own-rule) · [Feature details and limits](#feature-details-and-limits) · [Privacy](#privacy) · [How it fits together](#how-it-fits-together) · [If the pack does not load](#if-the-pack-does-not-load) · [Not ported](#not-ported) · [Checks still owed](#checks-still-owed) · [Development](#development) · [License](#license)

## Install

You need:

- Claude Code with plugin mods: plugins that run TypeScript hooks inside Claude Code. This build was checked on Claude Code 2.1.337 ([docs/spikes.md](docs/spikes.md)).
- Optional: `d2` on your PATH, for Diagrams to draw D2. It was checked with d2 0.10.1. nomnoml needs nothing.
- Optional: fontconfig (`fc-list` on your PATH), for a picture to find your system's font for a label in another script than Latin, Greek, Cyrillic or Korean, or with a symbol or an emoji. Without it, the pack looks where macOS, Windows and Noto keep their fonts.
- Optional: `git`, for `/prio-review`.
- Optional: API keys, for the judge and for external models only (see [Keys](#keys)). Every other feature runs without a key.

At the prompt of a terminal session:

```text
/plugin install cc-modpack --marketplace gosuda/claude-code-modpack
```

Claude Code asks "Add marketplace?": press `y`. Pick a scope; the user scope comes first. Then the pack's options screen opens with the keys at the top. Enter any keys you have, or press Esc to skip it. Claude Code answers "Installed cc-modpack. Plugin is now active."

From a shell:

```sh
claude plugin install cc-modpack --marketplace gosuda/claude-code-modpack
```

The shell shows no options screen. It names `/plugin configure cc-modpack@cc-modpack`, which opens that screen in a session.

In the desktop app, where `/plugin` does not run: click + next to the prompt box, then Plugins, Add marketplace with `gosuda/claude-code-modpack`, then Add plugin.

## Quick start

This switches on Diagrams and asks for one diagram. It needs no key. Steps 1 and 2 make no model call.

1. Open `/config` and type `cc-modpack`. Sixteen rows show, all off. Select `Diagrams · cc-modpack` with the arrow keys and press Space. The row turns `on`, and its settings and the `Diagram check` row show below it. Press Esc. The transcript says `Set Diagrams (cc-modpack) to on`.
2. Run `/modpack`. Its Features table reads `Diagrams          on`.
3. Ask Claude:

   ```text
   Draw a small diagram of how a pull request gets merged: open, review, CI, merge.
   ```

   Claude answers with a `d2` fence. With `d2` on your PATH, the pack draws it in place of the source. In tmux, on Claude Code 2.1.337 with haiku, the reply showed this:

   ```text
                                         ┌──────────┐                                   ┌────────┐
                 ┌───────approved───────▶│CI checks │──────────all checks pass─────────▶│ Merge  │
                 │                       │          │──────check fails, push fix────┐   │        │
                 │                       └──────────┘                               │   └────────┘
   ┌─────────┐   │                                                                  │
   │ Review  │───┘                                                                  └──▶┌──────────┐
   │         │◀─────────────────────────────request review──────────────────────────────│ Open PR  │
   └─────────┘──────────────────────────────changes requested──────────────────────────▶│          │
                                                                                        └──────────┘
   ```

What you see depends on where Claude Code runs:

| Where | What shows in place of the fence | Checked |
|---|---|---|
| A terminal that shows no pictures, or tmux without passthrough | D2's text drawing, as above | Live, Claude Code 2.1.337 |
| Any terminal without `d2` on PATH | The source, and "d2 could not draw it: d2 is not on PATH…" | Live, Wave 3 ([S12](docs/spikes.md#s12-resvg-wasm)) |
| kitty, Ghostty, or iTerm2 3.5 and later under fullscreen rendering | A picture | Not yet: [owed](#checks-still-owed) |
| The desktop app or VS Code | An SVG | Plugin test kit only: [owed](#checks-still-owed) |

Next: switch on [Loop guard](#loop-guard) or [Secret masking](#secret-masking), which need no key either, or add a key for the judge ([Keys](#keys)).

## Features

Seventeen switches. Each name links to how the feature works and where it stops.

"Sends" is the text a feature sends beyond Claude Code's own requests, and where it goes. Each such text passes the pack's outbound gate first (see [Privacy](#privacy)). "Costs" is what a feature can add to a bill: the judge and the providers bill their own calls, and Claude usage counts against your Claude plan or API account.

| Switch | What it does | Sends | Costs | Needs |
|---|---|---|---|---|
| [Stop gate](#stop-gate) | The judge reviews Claude's last reply when Claude stops, and a clear defect blocks that stop once | The reply, to the judge | Judge calls | A judge key |
| [Edit scorecard](#edit-scorecard-and-plan-scorecard) | The judge scores each edit before it is written; an ERROR or a WARN reaches Claude as advice to correct it | Each change, to the judge | Judge calls | A judge key |
| [Plan scorecard](#edit-scorecard-and-plan-scorecard) | The judge scores an approved plan, as advice for the next step | The plan, to the judge | Judge calls | A judge key |
| [Priority review](#priority-review) | `/prio-review [base]` runs 1 to 16 read-only reviewers that rank findings P0 to P3 and give a verdict | The change, to Claude reviewer agents | Claude usage | git |
| [Stream rules](#stream-rules-and-judged-rules) | Checks tool calls against your rule files, and reminds Claude of a rule its reply broke | Nothing | None | Rule files |
| [Judged rules](#stream-rules-and-judged-rules) | Asks the judge each rule that has a question; a yes becomes a warning | The reply and each edit, to the judge | Judge calls | Rule files, a judge key |
| [/omfg](#omfg) | `/omfg <complaint>` turns a complaint into a rule file once you confirm it | The complaint and recent conversation, to Claude | Claude usage | Nothing |
| [Model tuning](#model-tuning) | Adds a system prompt section tuned to the model's tier | Nothing of yours | Prompt tokens | Nothing |
| [Decision memory](#decision-memory) | Keeps the decisions your prompts make, per project, and brings them into new sessions | Each prompt, to Claude | Claude usage; prompt tokens | Nothing |
| [Turn watchdog](#turn-watchdog) | A read-only agent reviews the work after completed turns and leaves notes | Recent turns, to a Claude agent | Claude usage | Nothing |
| [Subagent routing](#subagent-routing) | Runs the agent types you choose on an external model | Those agents' requests, to the provider | Provider calls | A key per provider |
| [Ask model](#ask-model) | Adds `ask_model`, which puts one question to an external model | The question, to the provider | Provider calls | A key per provider |
| [Loop guard](#loop-guard) | Refuses a tool call that repeats more times in a row than the limit | Nothing | None | Nothing |
| [Diagrams](#diagrams) | Draws `d2` and `nomnoml` fences in place, and keeps Mermaid out of what you see | Nothing | Prompt tokens; a redraw turn when Claude writes Mermaid | `d2` on your PATH, for D2 |
| [Diagram check](#diagram-check) | Adds `check_diagram`, which reports diagram errors by line | Nothing | None | Diagrams on; `d2`, for D2 |
| [Privacy](#privacy) | Turns off Claude Code's analytics and error reporting | Nothing | None | Nothing |
| [Secret masking](#secret-masking) | Claude sees a variable name in place of each secret | Nothing | None | Nothing |

A judge key is the TypeSafe key, or the OpenRouter key with `Judge · backend` set to `openrouter`.

## Usage

### Switch features on in /config

**Every feature is off until you switch it on.** Several features send text off your machine or cost money, so each one waits for your opt-in.

Open `/config` and type `cc-modpack` in its search box. Each feature is one row, and its settings show below it while it is on. Diagram check's row shows once Diagrams is on. A change reloads the pack at once. A value the pack cannot use is refused, and the menu says why.

![The /config menu searched for cc-modpack: 16 switch rows, with Loop guard, Privacy and Secret masking on and their settings rows shown below them](docs/images/config.png)

### See what runs with /modpack

Run `/modpack`. It shows each feature as off, on or failed, with what it fell back on. It also shows which keys are set (never their values), the environment variables the pack reads, and each option it refused.

![The output of /modpack: the Features table, the Keys table with every key not set, the Session and Environment tables, and "No option problems."](docs/images/modpack.png)

The screenshots show Claude Code 2.1.337 in a throwaway config folder that was never logged in.

### Check your keys with /modpack probe

To check that the keys work, run `/modpack probe`. It asks first, because each call may cost money. Then it calls each backend that a switched-on feature uses, all at once: the judge, and each provider that Subagent routing routes to, or every provider while Ask model is on. Each call sends only a fixed check text, through the outbound gate: one judge question, or a request for a one-word reply. You get one row per backend: ok, with the time the call took and the model that answered, or why it failed. A backend in use with no key set gets a row and no call. The probe never calls a usage or quota endpoint. Under `claude -p` no one can confirm, so it calls nothing. `/modpack` alone never calls anything.

With no judge or provider in use, it answers: "Nothing to probe: no switched-on feature calls a judge or a provider. Nothing was called."

### Commands and tools the features add

Each exists only while its switch is on.

| Command or tool | Comes with | What it does |
|---|---|---|
| `/prio-review [base]` | Priority review | Reviews the change since `base`, or the uncommitted changes, with read-only reviewers ([more](#priority-review)) |
| `/omfg <complaint>` | /omfg | Drafts a rule file from your complaint and saves it once you confirm ([more](#omfg)) |
| `/decisions`, `/decisions delete <id>` | Decision memory | Lists the decisions kept for this project, or forgets one ([more](#decision-memory)) |
| `ask_model` (tool) | Ask model | Claude puts one question to an external model ([more](#ask-model)) |
| `check_diagram` (tool) | Diagram check | Claude checks D2 or nomnoml source and gets each error by line ([more](#diagram-check)) |

## Keys

Judge reviews and external models need API keys. Each key can come from a field on the pack's options screen or from an environment variable. Claude Code gives a plugin no other way to take a key: a plugin cannot write a key field itself, and the options screen is Claude Code's own.

### Enter keys on the options screen

1. Run `/modpack keys`. It opens the options screen for you, as this line does:

   ```text
   /plugin configure cc-modpack@cc-modpack
   ```

   Claude Code also shows the screen when you install the pack at the `/plugin` prompt.
2. The six key fields come first. The first is titled "TypeSafe key · enter keys here, change the rest in /config".

   ![The top of the /plugin configure dialog for cc-modpack: the six key fields come first, and the first one's title reads "TypeSafe key · enter keys here, change the rest in /config". Judge · key variable and Keys · approved variables follow the judge's settings.](docs/images/configure.png)

3. Select a key field with the arrow keys, and type or paste the key. The screen masks what you type. Leave a key you do not use empty.
4. Leave every other field as it is, and save the screen. It saves every value it shows into your user settings, defaults included, and it skips the pack's checks, so change the other settings in `/config` instead.
5. Run `/modpack`. Its Keys table says which keys are set, never their values, and lists each option the pack refused. A refused option uses its default, and its `/config` row is marked as refused.

Keys go to Claude Code's secure storage, never to `settings.json`.

### Or set environment variables

Each key field has its own variable. The pack reads a variable only after you approve it: list its name in `/config` under `Keys · approved variables`, such as `TYPESAFE_API_KEY, OPENROUTER_API_KEY`. The list is empty by default, so a key you set for another tool or account is never used by surprise. While an approved variable holds a value, the pack uses it in place of the field; while it is unset or empty, the pack uses the field. A variable not on the list is never read.

| Key field | Variable |
|---|---|
| TypeSafe | `TYPESAFE_API_KEY` |
| OpenRouter | `OPENROUTER_API_KEY` |
| MiniMax | `MINIMAX_API_KEY` |
| Moonshot | `MOONSHOT_API_KEY` |
| Z.ai | `ZAI_API_KEY` |
| DeepSeek | `DEEPSEEK_API_KEY` |

Set the variable where you start Claude Code, such as `export TYPESAFE_API_KEY=…` in your shell profile. The pack reads an approved variable only while a switched-on feature uses its key, once per session, with `printenv` (PowerShell where `printenv` cannot start, as on Windows). After you change a variable, run `/reload-plugins` or start a new session. `/modpack` says when a variable's key is in use, never its value. Secret masking and the outbound gate hide these keys as they hide the key fields.

To read the judge's key from a variable with another name, set `Judge · key variable` in `/config` to its name. While that variable holds a value, the judge uses it before the backend's own variable and the key field. Naming it there is its approval. Only your user settings can set these options, so a project cannot approve a variable or point the judge at another one.

When a switched-on feature needs a key that neither its field nor an approved variable holds, a toast at session start names it: the judge, each provider a Subagent routing route names, and Ask model's default route.

| Key | Used by |
|---|---|
| TypeSafe | The judge, with `Judge · backend` set to `typesafe` (the default) |
| OpenRouter | The judge, with `Judge · backend` set to `openrouter`; the `openrouter` route |
| MiniMax, Moonshot, Z.ai, DeepSeek | That provider's route, for Subagent routing and Ask model |

To check that the keys work, run [`/modpack probe`](#check-your-keys-with-modpack-probe).

## The pack's own rule

The pack never polls any vendor's usage or quota endpoint, never reuses another tool's OAuth token, and never spoofs a client identity. A request to a provider or to the judge carries its key, set by you, and the user-agent `cc-modpack/0.4.1`. Claude Code's own credentials never leave with it.

## Feature details and limits

How each switch works, and where it stops.

### Stop gate

Stop gate has the judge review Claude's last reply each time Claude stops. When the review finds a clear defect (an ERROR, with a defect probability of 0.9 or more), the gate blocks that stop once, and Claude goes on with the scorecard. The next stop in that chain is not reviewed. A PASS or a WARN lets the stop through, and a toast shows the verdict with its score, such as `WARN @0.42`.

The judge is TypeSafe, or TypeSafe's model through OpenRouter (`Judge · backend`). The reply leaves your machine for that service through the pack's outbound gate (see [Privacy](#privacy)).

A judge failure never blocks. With no key, an HTTP error, a malformed answer or a timeout, the stop goes through, a toast says "review skipped" and why, and `/modpack` keeps the cause. A network error or an HTTP 500, 502, 503 or 504 is sent once more at once. A review waits at most 90 seconds. If you interrupt Claude while a review runs, the wait ends at once and the stop goes through unreviewed. After an HTTP 401 or 403 the judge sends nothing more until the pack reloads.

### Edit scorecard and Plan scorecard

- Every outcome shows you a notice row whose head names the verdict and its score: `✓ PASS @0.04`, `! WARN @0.42` or `✗ ERROR @0.83`. The score is the highest defect probability the judge gave any dimension. ERROR starts at 0.70. PASS needs a score below 0.30 and "no concern" as the judge's likeliest answer on every dimension, so a WARN can carry a low score when the judge's likeliest answer is a concern.
- Edit scorecard reviews an edit before it is written. An ERROR lets the edit run and reaches Claude as the call's context, advising it strongly to fix each material defect, say why it is a defect, and not repeat that behavior. The same edit made again is reviewed again. A WARN likewise reaches Claude as context.
- Plan scorecard reviews a plan after you approve it, so its ERROR advises and never refuses.
- Each card Claude reads ends with a line that says it comes from the pack's judge, not from you, explains the score, and says what to do.
- The judge rates each change on correctness, completeness, complexity, filler, concurrency, performance and design. Its criteria count a swallowed error or silent fallback, work claimed done but not done, an option or compatibility layer nothing needs, a comment that narrates the change, padded or hedged prose, and a patch around a broken structure.
- Edit scorecard holds an edit at most 8 seconds for its scorecard. A later one lets the edit run and reaches Claude with its next request. With the `turn-end` cadence, each file gets one review when the turn ends, which never refuses.
- Plan scorecard reads the plan from ExitPlanMode's result, or from the `.md` file the result names in the `plans` folder of Claude Code's folder (`CLAUDE_CONFIG_DIR`, else `~/.claude`).
- Edit scorecard skips Claude Code's own bookkeeping in its folder (`CLAUDE_CONFIG_DIR`, else `~/.claude`): transcripts and memory under `projects/`, and plans under `plans/`. A plan goes to Plan scorecard instead, so it is judged once. Every other file in that folder, such as your settings, agents and skills, can be your work, so Edit scorecard reviews it. If the pack cannot place that folder, it reviews the bookkeeping too, and `/modpack` says so.
- A judge failure never blocks: the call runs, and the notice says why.

### Priority review

- `/prio-review [base]` reads the change with git: with a base, from its merge base with HEAD to the working tree; without one, the uncommitted changes.
- It shares the changed files among 1 to 16 reviewers by the size of the change, up to `Priority review · max reviewers`. They run as read-only background agents on `Priority review · reviewer model`.
- Only `/prio-review` starts a reviewer, and one review runs at a time.
- When the last reviewer reports, the findings merge into one verdict. You get a summary and a toast, and the whole report joins the conversation for Claude's next request.

### Stream rules and Judged rules

Both read rule files in omp's format: Markdown with a YAML frontmatter, in `.agents/rules` and `~/.agents/rules` (`Rules · folders`).

- The frontmatter must be a strict YAML subset. A file outside it is skipped, and `/modpack` lists it with its line and reason.
- Conditions are RE2 patterns, so a match takes linear time. A pattern RE2 cannot compile, such as a lookaround, skips the file. `astCondition` is not supported.
- The pack reads the folders again at each session start and when a rule file in them changes.

Stream rules:

- A tool call that matches a rule is refused with the rule's text (`tool-only`), or gets the text as context (`never`). With Code Mode on, a refusal becomes the script's thrown error.
- A reply is never interrupted. A rule that the reply's text broke reaches Claude as a reminder with its next request.
- A plugin's own calls are not checked. What a rule has fired resets when the pack reloads.

Judged rules:

- The judge gets each rule's question about the turn's answer, and about each edit after it ran. A yes at or above `Judged rules · threshold` becomes a warning Claude reads with its next request, and a notice you see at once. Nothing is held or rewritten.
- Reasoning and other tool calls are not judged.
- A judge failure never blocks. You see each cause once per load, and `/modpack` keeps it.

### /omfg

- `/omfg <complaint>` has the session's model draft one rule from the complaint and the recent conversation. A draft that does not read back as a rule goes back to the model with the reason, up to three times.
- You see the rule file in a question: save it, cancel, or type a change under Other, which makes a new draft. Only Save writes. An existing file is replaced only after a second question.
- Under `claude -p` no one can answer, so nothing is written and the draft is shown.
- A saved rule applies only while Stream rules or Judged rules, whichever reads its kind, is on.

### Model tuning

- The section's text depends on the model's tier and `Model tuning · weight`: at most 700, 1,600 or 3,000 characters.
- The text stays the same for each model, so the prompt cache holds.
- A routed agent gets its routed model's text, at the `auto` weight, from Subagent routing, whether Model tuning is on or off.

### Decision memory

- Each prompt you type, once it is in the session, goes to the extraction model (`Decision memory · extract model`, haiku by default) with the words just before it. A prompt shorter than `Decision memory · min prompt length` is skipped. Each decision the model finds must quote your prompt exactly.
- New decisions wait in a per-project store until a consolidation folds them into the list, every `Decision memory · consolidate minutes`.
- A new session gets the list as a system prompt section, up to `Decision memory · injection token limit` (15,000 tokens by default). The section stays the same for the whole session, so a new decision shows after the next start or reload.
- `/decisions` lists the decisions and deletes one.

### Turn watchdog

- After every `Watchdog · interval` turns of the main conversation that end with an answer, a read-only agent (Read, Grep, Glob) reviews the turns since its last review, on `Watchdog · model`.
- It reads your guidance from `WATCHDOG.md` and `.claude/WATCHDOG.md` in each folder from the project root down to the working folder.
- A guard drops empty and "looks good" notes, repeats, and notes below `Watchdog · min severity`. It keeps at most `Watchdog · max notes` below blocker. A nit is a toast. A concern is a note Claude reads with its next request. A blocker is a prompt that starts a turn.
- A cooldown follows each blocker. Until the turn it started ends, and through the next `Watchdog · immune turns` turns that end with an answer (3 by default), a blocker goes as a note Claude reads with its next request. The turn a blocker starts does not count toward `Watchdog · interval`. Your own turns that end before the blocker's prompt enters do count. With 0, the review after the next answered turn may start a turn again.
- After you interrupt a turn, a blocker goes as a note until a turn ends with an answer.
- Three failed reviews in a row stop the watchdog until the pack reloads.

### Plugin model calls and CLAUDE_CODE_ATTRIBUTION_HEADER

In Claude Code 2.1.337, while `CLAUDE_CODE_ATTRIBUTION_HEADER` is off (`0`, `false`, `no` or `off`), the API refuses a plugin's direct model calls with HTTP 429, and agents still answer. So under that setting Decision memory and /omfg make each model call as a background agent of the pack's own: one type per model, `cc-modpack:model-call-<n>`, with one turn and none of the session's tools (in an interactive session Claude Code adds two of its own: SubagentHandback, which hands the reply back, and advisor). The model is never offered these types, and each reply goes to the feature, never into the conversation. While a call runs, Claude Code's status line can read "Waiting for 1 background agent to finish". An agent's request also carries Claude Code's own agent instructions, so each call sends more tokens than a direct one. `/modpack` says when this applies. The pack never changes the setting.

### Subagent routing

Subagent routing runs the agent types you choose on a model outside Claude. Explore, Plan and general-purpose each have a route row; `Routing · extra routes` takes other types as `type=route` pairs, such as `reviewer=deepseek`. A route is a provider: MiniMax, Moonshot (Kimi), Z.ai (GLM), DeepSeek or OpenRouter. Each needs its key (see Keys) and uses the model in its `Routes · <provider> model` row, or the pack's default. The main conversation stays on Claude.

When Claude starts an agent of a routed type, the pack sets the agent's model to the route's model id. Each request that agent makes then goes to the provider's Anthropic-format endpoint, with the provider's key, and the answer streams back as it comes. The pack sends only the fields that endpoint takes: never your account id, Claude Code's billing line or a tool that runs on Anthropic's servers. Text passes the outbound gate. A request the pack cannot route is refused with its cause, which `/modpack` keeps; it never goes to Claude instead.

- Message Threads are off. With Message Threads, Claude Code sends an agent's requests after its first as continues, which carry only the new turns and leave the rest on Anthropic's server. No provider has the rest. So while any type is routed, the pack sets `CLAUDE_CODE_TETHER_LIVE=0` when the session starts, and the whole session, main conversation included, runs without Message Threads. Each request then sends the whole conversation, as it does whenever Message Threads are off. Claude Code reads the variable once per session, before its first request. If you switch routing on in `/config` later in a session, a routed agent's later requests can come as continues; the pack refuses them and says to restart Claude Code with routing on. Switching routing off brings Message Threads back at the next start. Programs the session starts, such as a `claude` run from its shell, inherit the variable.
- Agents a routed agent starts. An agent inherits its parent's model, so a child of a routed agent would run on its parent's route. A child whose own type is not routed runs on the main conversation's model instead, even when its type's definition names another model; a model the call names still wins. A fork keeps its parent's route.
- Auto mode. Auto mode checks an action on Anthropic's server, along with the request that asked for it, and a provider runs no such check. What follows depends on the session; this was seen on Claude Code 2.1.337 with Code Mode on:
  - With Privacy off, Claude Code notices the missing verdict at a routed agent's first action and checks each later action itself, with separate requests to Claude, so nothing asks. Those requests carry the agent's actions to Anthropic.
  - With Privacy on, Claude Code has no check of its own to fall back on, so each action of a routed agent asks: "Auto mode can't check actions in this session, so this one needs your approval". The prompt names the agent's type and shows the agent's own one-line summary of the action, and its default answer is No. A step that wrote a secret into a file asked with its summary alone; the key was nowhere on screen.
  - With Code Mode off, these prompts were not seen. There, a Bash command shows a secret as its `$CCMP_` name, but an Edit or Write that puts a secret into a file can show the value in its diff (see Secret masking).
- The review at an agent's end. When a routed agent ends, auto mode can send one more request on its model, asking Anthropic's server to review the agent's work. The pack answers it with an empty reply and sends nothing on. Just before it, Claude Code sends the provider a token count of the word "foo". Claude Code then checks the work with a request of its own to Claude, with Privacy on or off.
- Tuning text. A routed request's system prompt ends with the routed model's text from Model tuning's table. MiniMax-M4, MiniMax's default here, and `deepseek-flash` get none: the source of that table tunes only MiniMax's M2 and M3 series, and DeepSeek ids that carry a v or r version.

No run has used a real provider key yet. Each route was checked against a local stand-in for the provider.

### Ask model

Ask model adds the `ask_model` tool (`mcp__cc-modpack__ask_model`). It asks a model outside Claude one question and returns the answer, headed by the name of the model that answered and the tokens it used. That model sees only the prompt, not the conversation, files or tools. Claude uses the tool when you ask for a second opinion.

It uses the same routes and keys as Subagent routing, and `Ask model · default route` picks the provider when a call names none. The prompt leaves your machine through the outbound gate. A failure comes back as the call's error, with its cause, and nothing goes to Claude instead.

Outside auto mode, Claude Code asks before each `ask_model` call: a plugin tool that only reads still goes through the permission check. To let it run without asking, add `mcp__cc-modpack__ask_model` to `permissions.allow` in your own settings. The pack writes no allow rules.

### Loop guard

Loop guard refuses a tool call when the same agent has just made that exact call `limit` times in a row (4 by default), and tells the model to change its approach. A new prompt, or a successful call of another kind, starts the count again.

Loop guard hooks every tool. Claude Code's plugin types say that a hook that may match a tool, even one that only passes the call on, turns off for that tool a web fetch's or web search's move to the background, a served call's live output, and Code Mode's wait for a stopped result. The `tool.run` event's doc in `.claude-plugin/types/claude-code/index.d.ts`, as Claude Code 2.1.337 lays it, says so for `tool.run` and `tool.call`. So, by the types, those three stay off for every tool while Loop guard is on. No live run has observed this: Claude Code 2.1.337 ran no WebFetch on the main thread.

### Secret masking

Secret masking hides keys and tokens from Claude. Each one becomes the name of an environment variable, such as `$CCMP_AWS_ACCESS_KEY_1` (or `$CCMP_1` with labels off), and the pack sets that variable to the real value.

#### Where the real value can still show

- On screen, for a file write outside the project folder. Edit, Write and NotebookEdit get the real value written into the file's content, never into its path. In auto mode, such a write inside the project folder runs without asking, whether Claude calls the tool or a script does. One outside the project folder asks, and the diff in its prompt shows the value.
- On screen, for a name past the pool. The pack can set four names per kind of secret, one per pack key, one per key variable and one for the judge's key variable, and 32 without a label. A command that uses a name past those carries the value in an `export` line, so in auto mode it asks and its prompt shows the value, and `claude -p` in auto mode refuses it; `/modpack` says so.
- In `claude -p` output. When a Write that restores a secret is refused at its approval step, the stream-json output carries the real value: `result.permission_denials` holds the refused call's input. The transcript does not.
- In the transcript, for a command a Code Mode script builds from an unmasked value. It runs with the value in it, and the transcript keeps the script's calls as Claude Code recorded them, value included (see With Code Mode on, below).

Everywhere else, Claude and its prompts show the name:

- Shell commands run as Claude wrote them. The shell expands the name, and what the command prints is masked as Bash returns it. In auto mode the classifier judges the command as written, so it runs without a prompt that shows the key.
- Outside auto mode, Claude Code asks before any Bash command that reads a variable, and no allow rule covers that ask. So each command that uses a `$CCMP_` name asks, and its prompt shows the name, not the key. `claude -p` without auto mode refuses such a command.

#### What it masks

It masks every row the conversation keeps: prompts, `!` output, Claude's replies, tool results, attachments, hook context, notes, compaction summaries, notices and the message queue's record. It cannot change the record of a tool call, which Claude Code keeps as the call was made. Each new agent's task ends with a line that explains the names.

- A `$CCMP_` name in file content always becomes the value, so Claude cannot write the name itself into a file.
- A fake key typed into a test is masked like a real one, and a redaction marker in written content is refused. So the pack's system prompt section tells Claude to have a test generate random fake keys when it runs, or to write such a file with a throwaway script that generates them.
- A name with no secret behind it is refused, with a note that tells Claude to read the secret's source again. Such a name is a made-up one, or one from before a restart whose secret has not been read since. A read counts at once: a script that reads a secret can use its name in its next command, after a restart too.
- Names last with the conversation. The pack keeps each name with a keyed tag of its value, never the value, in the transcript. So a secret read again after a resume gets back its name, whether a new process resumed the conversation or `/resume` did. The pack keeps the names at the end of each turn, so a secret first read in a turn that a stopped process cut short gets a new name.
- Values do not last past the process. After a restart a name holds no secret until its secret is read again. A reload keeps the values: the pack finds them in the environment and checks each against its tag. `/clear`, or a switch to another conversation, takes each value the new conversation does not hold out of the environment. Switching Secret masking off takes the values out of the environment at the reload that follows. A toast names any value it could not unset, which then stays until Claude Code exits.

**This is best effort, not a security boundary.** The values live in Claude Code's environment: any shell command can print them (`env`, `printenv`; the output is masked again), and another plugin can read them. Another plugin's tool hooks can see a value written into a file. The pack writes no value to disk.

#### With Code Mode on

Results are masked as each tool returns them, so a Code Mode script gets the names too. That holds for Bash, Read (a script's `file().text()` is a Read), Grep, Glob and LSP.

- In a script, write the name in the command's own text: `` $`echo "$CCMP_AWS_ACCESS_KEY_1"` ``. A name passed in as a value (`${x}`) is quoted, so the shell prints the name, not the secret.
- A failed command whose output held a secret comes back as a refusal that holds the masked output. A script sees it fail with exit code 1, whatever the command's own code was.
- Other tools are not hooked, so a script gets their results unmasked. WebFetch and WebSearch bring text from the web and would lose their move to the background. MCP tools and resources bring text from their servers. A subagent's or a forked skill's report carries names already, because its own tool results are masked. What the script prints or returns is still masked before Claude reads it. A command the script builds from an unmasked value runs with the value in it, and the transcript keeps the script's calls as Claude Code recorded them, value included.
- Claude Code's plugin types say that a tool a plugin hooks loses a web fetch's or web search's move to the background, a served call's live output, and Code Mode's wait for a stopped result. Secret masking hooks Bash, Read, Grep, Glob, LSP, Edit, Write and NotebookEdit, so those lose them while it is on. It leaves WebFetch and WebSearch alone, so they keep their move to the background.
- If masking a result fails, the call is refused and `/modpack` keeps a note.

### Diagrams

Diagrams asks Claude to draw each new diagram with D2 or nomnoml, never Mermaid, and draws each closed `d2` or `nomnoml` fence in place. The terminal shows a picture where it can show pictures (kitty, Ghostty, or iTerm2 3.5 and later under fullscreen rendering), else D2's text drawing, else the source. A diagram whose text drawing is wider than the pane shows its source under one dim line: "Too wide to draw here." So the system prompt section asks Claude for a narrow diagram: top to bottom, at most three shapes side by side, label lines of about 20 characters, and details in the prose around the diagram rather than in its shapes. Nothing enforces it; with Diagram check on, `check_diagram` measures the width, so Claude can see a diagram is too wide before you do. The section is the same text for the whole session, whatever the size of the pane. The desktop app, VS Code and the mobile apps draw an SVG. D2 needs the `d2` command on your PATH; nomnoml needs nothing.

D2's text drawing gives every character one cell, but a terminal gives a Korean, Japanese or Chinese character, or an emoji, two. The pack takes that many cells of padding out of each label's row, so the boxes stay in line. A label with too little padding around it leaves its row a little off.

A picture is drawn with the bundled Noto Sans, which holds Latin, Greek and Cyrillic, and no arrow or check mark. For a label with anything else (another script, a symbol, an emoji), the pack takes fonts from your system: ones that fontconfig (`fc-list`) says hold the label's characters, or else ones at the paths where macOS, Windows or a Linux distribution keeps a font for that script, for symbols or for emoji. Where your system has none, Hangul, kana and the Han characters that Korean uses are drawn with the bundled Noto Sans KR, and anything else shows as empty boxes. `fc-list` gets only the code points of the label's characters. The pack reads at most eight font files for a picture, each of at most 32 MiB.

resvg 2.6.2 sets three limits on those fonts. It draws no colour font, so an emoji shows only where your system has an outline emoji font, such as DejaVu Sans or Noto Emoji. A label in a script that joins letters into new shapes, such as Devanagari or Bengali, can show boxes: resvg drops a fallback font that shapes the label into a different number of glyphs. And a character that no font holds can leave the characters after it in its label as boxes too.

A Mermaid fence shows as a one-line notice, and Claude is asked once to redraw it. Claude still reads, quotes and edits an existing Mermaid file when you ask, and you see the notice in place of each Mermaid diagram. A fence that quotes a Mermaid diagram from a `.mmd`, `.mermaid` or Markdown file that Claude read in the same turn gets no redraw request. An edited copy gets one. With the Mermaid policy set to block, the default, a Write or Edit that adds a Mermaid fence or writes a `.mmd` or `.mermaid` file is refused, except under the exempt paths. So an edit of a `.mmd` file needs an exempt path or the steer policy.

Diagrams hooks Read while it is on, to see each Mermaid source Claude reads. With the Mermaid policy set to block it also hooks Write, Edit and SendUserFile, and Diagram check hooks Write and Edit while `Diagram check · check written files` is on. Each hooked tool loses what a hooked tool loses (see [Loop guard](#loop-guard)).

### Diagram check

Diagram check needs Diagrams on. It adds the `check_diagram` tool, which checks D2 or nomnoml source and returns each error at its line and column. For a clean D2 diagram it also gives the width of its text drawing, laid out with `Diagrams · D2 layout`, and says when that is over the 76 columns an 80-column reply leaves, with how to narrow it.

Outside auto mode, Claude Code asks before each `check_diagram` call: a plugin tool that only reads still goes through the permission check. To let it run without asking, add `mcp__cc-modpack__check_diagram` to `permissions.allow` in your own settings. The pack writes no allow rules.

With "check written files" on, a Write or Edit that would leave a `.d2` or `.nomnoml` file with an error is refused, with the errors. A check that cannot run, such as one without `d2`, lets the write through, and `/modpack` says so.

## Privacy

The Privacy switch sets `DISABLE_TELEMETRY=1` and `DISABLE_ERROR_REPORTING=1` when the session starts, or at the reload that switches it on. Each has its own setting row. Set at session start, it stopped Claude Code's analytics batches for the rest of the session. No run measured the reload case or the effect of `DISABLE_ERROR_REPORTING`. Programs the session starts inherit both. Switching Privacy off applies at the next start.

Privacy does not touch server-side usage accounting, other tools' telemetry or OpenTelemetry export. It does not offer `CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC`, because that changes how Claude Code handles credentials on rewritten requests.

What the pack itself does with your data:

- Every text a feature sends passes the outbound gate first. The gate replaces the pack's own keys and known key formats with a `REDACTED` marker. With Secret masking on, it also puts each secret's name in place of its value.
- Keys stay in Claude Code's secure storage. `/modpack` never shows their values.
- The pack keeps only its own records: Decision memory's decisions, per project, and Secret masking's tag key, in Claude Code's plugin store, and Secret masking's names and tags in the transcript. /omfg writes the rule files you save. None of these records holds a secret value.
- The main conversation always stays on Claude. Subagent routing moves only the agent types you route.

## How it fits together

![How the pack loads: options pass parse, install runs each switched-on feature in table order, and each text a feature sends passes the outbound gate before it goes to Claude, the judge or a provider](docs/images/architecture.svg)

- `parse` checks each option with Valibot. A refused value uses its default, and `/config` and `/modpack` show the problem.
- `install` runs the switched-on features in feature-table order, each in its own try, so a throw stops only that feature and leaves a note in `/modpack`. A switched-off feature registers nothing, and its tools are hidden.
- The first feature installed runs outermost. Secret masking installs last, so its restore runs innermost and no other feature of the pack sees a real secret.
- The picture's source is [docs/architecture.d2](docs/architecture.d2).

## If the pack does not load

Claude Code checks each saved option against its type in the pack's manifest. A value of the wrong type, such as text where a number belongs, makes Claude Code refuse the whole module: no feature runs, and `/modpack` is an unknown command. Fix the value in `~/.claude/settings.json`, in the pack's `options` under `pluginConfigs`, then restart Claude Code.

## Not ported

The pack ports the useful parts of oh-my-pi (omp), omp2, dstack-reflector and omp-plugin-dynamic-system-prompt, and takes behaviour from dalgona's spec documents without its code. It leaves out:

- Subscription OAuth and spoofed client identities: omp's Claude Code fingerprint, Codex attestation and Cursor, Copilot and Antigravity headers; dalgona's reused OAuth client ids; omp2's user-agent spoofs. They risk your accounts and break the providers' terms.
- What Claude Code already has: an on-demand advisor, approval modes (auto mode), memory backends, a tool bus (ToolSearch), workflows, recovery of tool outcomes (`--resume`), remote runners, and a doctor beyond `/modpack` (`claude doctor`).
- Native or Rust-only parts with no gain on Claude: hashline edits and read summaries, tool dialects, argument repair, the catalog compiler and `astCondition`.
- Unwired in its source: snapcompact.
- Declined: result blanking and report_issue.

## Checks still owed

Each check below needs something this build did not have. [docs/spikes.md](docs/spikes.md#owed) lists each with what to look for.

- Real keys. Every judge and provider path ran against local stand-ins. A live run needs a TypeSafe key, an OpenRouter key, and a key for each of MiniMax, Moonshot, Z.ai and DeepSeek.
- Desktop and VS Code. Diagrams drawn as SVG in replies and the Mermaid notice passed only the plugin test kit. They need a desktop session and a VS Code session. The `SendUserFile` guard passed only the kit too, because no session run here offered that tool.
- Pictures in a real terminal. No one has looked at a diagram drawn as a picture in kitty, Ghostty or iTerm2. That needs a person at such a terminal.
- Fonts inside Claude Code. The font finder ran outside Claude Code, in Bun on Ubuntu, with real fontconfig, real font files and the vendored resvg: Korean, Japanese, Chinese, Thai, Hebrew and Arabic labels, arrows and check marks drew. Inside Claude Code, `fc-list` and a font read in ranges passed only fakes. No one has checked the font paths for macOS and Windows.
- Keys from environment variables inside Claude Code. Reading the key variables and `Judge · key variable` passed only fakes in the plugin test kit. No one has run it in a Claude Code session, or its PowerShell path on Windows.
- `/modpack keys` inside Claude Code. It asks the engine to run `/plugin configure cc-modpack@cc-modpack` once the session is idle, which the test kit never reaches, so no one has seen it open the screen. If it does not, type that line.

## Development

The pack is TypeScript that Claude Code runs as a plugin mod. `hooks/register.ts` is the entry point. `hooks/core/` holds the feature table (`features.ts`), option parsing (`config.ts`), the install contract (`install.ts`), the outbound gate (`outbound.ts`) and `/modpack` (`gui.ts`). Each feature is `hooks/features/<feature>.ts`, most with their pure logic in `<feature>.lib.ts`, and the tests are in `tests/`.

```sh
git clone https://github.com/gosuda/claude-code-modpack
cd claude-code-modpack
scripts/verify.sh
```

`scripts/verify.sh` is the gate. It needs `claude`, `bun`, `sha256sum` and a `grep` with `-P` (GNU grep), and it fetches TypeScript 5.9.3 through `bunx`. It was run on Linux only. A fresh clone also needs `tmux`: `.claude-plugin/types/` is not in git, and only an interactive `claude --plugin-dir` load lays those types, so the script starts one in a private tmux server. Each `claude` run gets a throwaway config folder, so the script never reads or writes your own settings.

It checks, in order: the vendored files against `hooks/vendor/SHA256SUMS`, `claude plugin validate`, that `plugin.json` matches the feature table (`scripts/drift.ts`), `tsc` with the strict `tsconfig.json`, the tests under `claude plugin test`, and that no `any`, non-null `!` or `as unknown as` slipped in. On Claude Code 2.1.337 it passes 617 tests in 27 files.

To try your working copy, start `claude --plugin-dir <path to your clone>`. It loads the pack from disk for that session. An interactive load also lays Claude Code's plugin types in `.claude-plugin/types/`, which `tsc` needs.

[docs/spikes.md](docs/spikes.md) records each Claude Code behaviour the pack relies on that the plugin types leave open, the run that showed it, and the checks still owed.

### Contributing

Open issues and pull requests on [gosuda/claude-code-modpack](https://github.com/gosuda/claude-code-modpack/issues). Run `scripts/verify.sh` before you open a pull request; it must pass. A new switch needs its row in `hooks/core/features.ts` and its fields in `.claude-plugin/plugin.json`, in the same order; `scripts/drift.ts` checks that they agree. Every change keeps [the pack's own rule](#the-packs-own-rule).

## License

Apache-2.0. See [LICENSE](LICENSE) and [NOTICE](NOTICE).

Parts are ported from oh-my-pi and omp2 (MIT), dstack-reflector (Apache-2.0) and omp-plugin-dynamic-system-prompt (MIT). Loop guard, Secret masking, Turn watchdog and the outbound gate's key formats follow dalgona's spec documents, reimplemented; no dalgona code is copied, and dalgona's author approved publishing them here. The vendored libraries are Valibot, re2js, nomnoml, graphre, resvg-wasm and the Noto Sans font, each with its license in `hooks/vendor/`. NOTICE also lists the Rust crates compiled into resvg-wasm, with their licenses. D2 is not shipped: the pack runs the `d2` you install. NOTICE names each source, the files that came from it and its license.
