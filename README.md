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

Loop guard hooks every tool. Claude Code's plugin types say that a hook that may match a tool, even one that only passes the call on, turns off for that tool a web fetch's or web search's move to the background, a served call's live output, and Code Mode's wait for a stopped result. The `tool.run` event's doc in `.claude-plugin/types/claude-code/index.d.ts` says so, and says the same holds at `tool.call` (line 5895 in the types Claude Code 2.1.337 laid). So, by the types, those three stay off for every tool while Loop guard is on. No live run has observed this: Claude Code 2.1.337 ran no WebFetch on the main thread.

## Secret masking

Secret masking hides keys and tokens from Claude. Each one becomes the name of an environment variable, such as `$CCMP_AWS_ACCESS_KEY_1` (or `$CCMP_1` with labels off), and the pack sets that variable to the real value. It masks every row the conversation keeps: prompts, `!` output, Claude's replies, tool results, attachments, hook context, notes, compaction summaries, notices and the message queue's record. It cannot change the record of a tool call, which Claude Code keeps as the call was made.

- Shell commands run as Claude wrote them. The shell expands the name, and what the command prints is masked again. In auto mode the classifier judges the command as written, so it runs without a prompt that shows the key.
- Outside auto mode, Claude Code asks before any Bash command that reads a variable, and no allow rule covers that ask. So each command that uses a `$CCMP_` name asks, and its prompt shows the name, not the key. `claude -p` without auto mode refuses such a command.
- Edit, Write and NotebookEdit get the real value written into the file's content, never into its path. A `$CCMP_` name in file content always becomes the value, so Claude cannot write the name itself into a file.
- In auto mode, a Write or Edit inside the project folder that restores a secret runs without asking, whether Claude calls the tool or a script does. One outside the project folder asks, and the diff in its prompt shows the value.
- Under `claude -p`, when a Write that restores a secret is refused at its approval step, the stream-json output carries the real value: `result.permission_denials` holds the refused call's input. The transcript does not.
- A name with no secret behind it is refused, with a note that tells Claude to read the secret's source again. Such a name is a made-up one, or one from before a restart whose secret has not been read since. In Code Mode a read counts once its script ends: after a restart, a script that reads the secret and then uses its name is refused, and the name works from the next call on.
- Names last with the conversation. The pack keeps each name with a keyed tag of its value, never the value, in the transcript. So a secret read again after a resume gets back its name, whether a new process resumed the conversation or `/resume` did. The pack keeps the names at the end of each turn, so a secret first read in a turn that a stopped process cut short gets a new name.
- Values do not last past the process. After a restart a name holds no secret until its secret is read again. A reload keeps the values: the pack finds them in the environment and checks each against its tag. `/clear`, or a switch to another conversation, takes each value the new conversation does not hold out of the environment. Switching Secret masking off leaves the values in the environment until Claude Code exits, and nothing masks them then.
- The pack can set four names per kind of secret, one per pack key, and 32 without a label. A command that uses a name past those carries the value in an `export` line, so in auto mode it asks and its prompt shows the value; `/modpack` says so.

This is best effort, not a security boundary. The values live in Claude Code's environment: any shell command can print them (`env`, `printenv`; the output is masked again), and another plugin can read them. Another plugin's tool hooks can see a value written into a file. The pack writes no value to disk.

In Code Mode, a script gets what its commands print before the pack masks it. So a script that reads a secret holds the real value, and a command it builds from that value runs with the value in it. The transcript keeps the script's calls as Claude Code recorded them, value included, and a permission prompt for that command shows the value.

## If the pack does not load

Claude Code checks each saved option against its type in the pack's manifest. A value of the wrong type, such as text where a number belongs, makes Claude Code refuse the whole module: no feature runs, and `/modpack` is an unknown command. Fix the value in `~/.claude/settings.json`, in the pack's `options` under `pluginConfigs`, then restart Claude Code.

## License

Apache-2.0. See [LICENSE](LICENSE) and [NOTICE](NOTICE).
