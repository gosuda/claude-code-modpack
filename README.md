Unofficial; not affiliated with Anthropic.

# Claude Code Modpack

Claude Code Modpack is one plugin that adds judge reviews, rules, external models for subagents, secret masking, a loop guard, diagrams and privacy settings to Claude Code. Each feature is an on/off row in Claude Code's own `/config` menu, with its settings beside it.

Status: under construction. Loop guard, Secret masking, Model tuning and Privacy are built. The other switches are in place, and `/modpack` shows them as not built yet.

## Install

At the prompt of a terminal session:

```
/plugin install cc-modpack --marketplace gosuda/claude-code-modpack
```

Answer `y` to add the marketplace, then pick a scope.

From a shell:

```
claude plugin install cc-modpack --marketplace gosuda/claude-code-modpack
```

In the desktop app, where `/plugin` does not run: click + next to the prompt box, then Plugins, Add marketplace with `gosuda/claude-code-modpack`, then Add plugin.

## Keys

Judge reviews and external models need API keys. Enter them on the pack's options screen, which lists the keys first. Claude Code shows that screen when you install the pack, and this line opens it again:

```
/plugin configure cc-modpack@cc-modpack
```

Change every other setting in `/config`, not on that screen. The screen skips the pack's checks, and it saves every value it shows into your user settings, defaults included. Then run `/modpack`. It shows which keys are set, never their values, and lists each option the pack refused. A refused option uses its default, and its `/config` row is marked as refused.

Keys go to Claude Code's secure storage, never to `settings.json`.

## Use

Every feature is off until you switch it on in `/config`. Several features send text off your machine or cost money, so each one waits for your opt-in.

The pack never polls any vendor's usage or quota endpoint, never reuses another CLI's OAuth token, and never spoofs a client identity.

## Loop guard

Loop guard refuses a tool call when the same agent has just made that exact call `limit` times in a row (4 by default), and tells the model to change its approach. A new prompt, or a successful call of another kind, starts the count again.

Loop guard hooks every tool. Claude Code's plugin types say that a `tool.call` hook that may match a tool turns off, for that tool, WebFetch and WebSearch moving to the background, a served call's live output, and Code Mode's wait for a stopped result. So while Loop guard is on, those three stay off for every tool.

## Secret masking

Secret masking hides keys and tokens from Claude. Each one becomes the name of an environment variable, such as `$CCMP_AWS_ACCESS_KEY_1` (or `$CCMP_1` with labels off), and the pack sets that variable to the real value. It masks every row the conversation keeps: prompts, `!` output, Claude's replies, tool results, attachments, hook context, notes, compaction summaries, notices and the message queue's record.

- Shell commands run as Claude wrote them. The shell expands the name, and what the command prints is masked again. In auto mode the classifier judges the command as written, so it runs without a prompt that shows the key.
- Outside auto mode, Claude Code asks before every command that reads a variable, because it cannot check the value ahead. The prompt shows the name, not the key. `claude -p` without auto mode refuses such a command.
- Edit, Write and NotebookEdit get the real value written into the file's content, never into its path. That changes the call, so in auto mode a write outside the project folder asks, and its prompt shows the key. A script's write inside the project folder runs without asking.
- A name with no secret behind it, such as one from before a restart or a made-up one, is refused with a note that tells Claude to read the secret's source again. A secret read again after a restart gets a new name: the pack never gives another secret a name that the main conversation shows.
- A reload keeps the values: the pack finds them in the environment and checks each against its keyed tag. `/clear`, `/resume` and the like take the values out of the environment.
- The pack can set four names per kind of secret, one per pack key, and 32 without a label. A command that uses a name past those carries the value in an `export` line, so in auto mode it asks; `/modpack` says so.

This is best effort, not a security boundary. The values live in Claude Code's environment: any shell command can print them (`env`, `printenv`; the output is masked again), and another plugin can read them. Another plugin's tool hooks can see a value written into a file. The pack writes no value to disk.

## License

Apache-2.0. See [LICENSE](LICENSE) and [NOTICE](NOTICE).
