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

- Shell commands run as Claude wrote them. The shell expands the name, and what the command prints is masked as Bash returns it. In auto mode the classifier judges the command as written, so it runs without a prompt that shows the key.
- Outside auto mode, Claude Code asks before any Bash command that reads a variable, and no allow rule covers that ask. So each command that uses a `$CCMP_` name asks, and its prompt shows the name, not the key. `claude -p` without auto mode refuses such a command.
- Edit, Write and NotebookEdit get the real value written into the file's content, never into its path. A `$CCMP_` name in file content always becomes the value, so Claude cannot write the name itself into a file.
- In auto mode, a Write or Edit inside the project folder that restores a secret runs without asking, whether Claude calls the tool or a script does. One outside the project folder asks, and the diff in its prompt shows the value.
- Under `claude -p`, when a Write that restores a secret is refused at its approval step, the stream-json output carries the real value: `result.permission_denials` holds the refused call's input. The transcript does not.
- A name with no secret behind it is refused, with a note that tells Claude to read the secret's source again. Such a name is a made-up one, or one from before a restart whose secret has not been read since. A read counts at once: a script that reads a secret can use its name in its next command, after a restart too.
- Names last with the conversation. The pack keeps each name with a keyed tag of its value, never the value, in the transcript. So a secret read again after a resume gets back its name, whether a new process resumed the conversation or `/resume` did. The pack keeps the names at the end of each turn, so a secret first read in a turn that a stopped process cut short gets a new name.
- Values do not last past the process. After a restart a name holds no secret until its secret is read again. A reload keeps the values: the pack finds them in the environment and checks each against its tag. `/clear`, or a switch to another conversation, takes each value the new conversation does not hold out of the environment. Switching Secret masking off takes the values out of the environment at the reload that follows. A toast names any value it could not unset, which then stays until Claude Code exits.
- The pack can set four names per kind of secret, one per pack key, and 32 without a label. A command that uses a name past those carries the value in an `export` line, so in auto mode it asks and its prompt shows the value; `/modpack` says so.

This is best effort, not a security boundary. The values live in Claude Code's environment: any shell command can print them (`env`, `printenv`; the output is masked again), and another plugin can read them. Another plugin's tool hooks can see a value written into a file. The pack writes no value to disk.

Results are masked as each tool returns them, so a Code Mode script gets the names too. That holds for Bash, Read (a script's `file().text()` is a Read), Grep, Glob and LSP.

- In a script, write the name in the command's own text: `` $`echo "$CCMP_AWS_ACCESS_KEY_1"` ``. A name passed in as a value (`${x}`) is quoted, so the shell prints the name, not the secret.
- A failed command whose output held a secret comes back as a refusal that holds the masked output. A script sees it fail with exit code 1, whatever the command's own code was.
- Other tools are not hooked, so a script gets their results unmasked. WebFetch and WebSearch bring text from the web and would lose their move to the background. MCP tools and resources bring text from their servers. A subagent's or a forked skill's report carries names already, because its own tool results are masked. What the script prints or returns is still masked before Claude reads it. A command the script builds from an unmasked value runs with the value in it, and the transcript keeps the script's calls as Claude Code recorded them, value included.
- Claude Code's plugin types say that a tool a plugin hooks loses a web fetch's or web search's move to the background, a served call's live output, and Code Mode's wait for a stopped result. Secret masking hooks Bash, Read, Grep, Glob, LSP, Edit, Write and NotebookEdit, so those lose them while it is on. It leaves WebFetch and WebSearch alone, so they keep their move to the background.
- If masking a result fails, the call is refused and `/modpack` keeps a note.

## Diagrams

Diagrams asks Claude to draw with D2 or nomnoml, never Mermaid, and draws each closed `d2` or `nomnoml` fence in place. The terminal shows a picture where it can show pictures (kitty, Ghostty, iTerm2), else D2's text drawing, else the source. A diagram whose text drawing is wider than the pane shows its source under one dim line: "Too wide to draw here." The desktop app, VS Code and the mobile apps draw an SVG. D2 needs the `d2` command on your PATH; nomnoml needs nothing.

A Mermaid fence shows as a one-line notice, and Claude is asked once to redraw it. With the Mermaid policy set to block, a Write or Edit that adds a Mermaid fence or a `.mmd` file is refused, except under the exempt paths.

## Diagram check

Diagram check needs Diagrams on. It adds the `check_diagram` tool, which checks D2 or nomnoml source and returns each error at its line and column.

Outside auto mode, Claude Code asks before each `check_diagram` call: a plugin tool that only reads still goes through the permission check. To let it run without asking, add `mcp__cc-modpack__check_diagram` to `permissions.allow` in your own settings. The pack writes no allow rules.

With "check written files" on, a Write or Edit that would leave a `.d2` or `.nomnoml` file with an error is refused, with the errors. A check that cannot run, such as one without `d2`, lets the write through, and `/modpack` says so.

## If the pack does not load

Claude Code checks each saved option against its type in the pack's manifest. A value of the wrong type, such as text where a number belongs, makes Claude Code refuse the whole module: no feature runs, and `/modpack` is an unknown command. Fix the value in `~/.claude/settings.json`, in the pack's `options` under `pluginConfigs`, then restart Claude Code.

## License

Apache-2.0. See [LICENSE](LICENSE) and [NOTICE](NOTICE).
