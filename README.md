Unofficial; not affiliated with Anthropic.

# Claude Code Modpack

Claude Code Modpack is one plugin that adds judge reviews, rules, external models for subagents, secret masking, a loop guard, diagrams and privacy settings to Claude Code. Each feature is an on/off row in Claude Code's own `/config` menu, with its settings beside it.

Status: under construction (Wave 1 of 7). The switches and settings are in place; the features behind them are not built yet.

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

## Use

Every feature is off until you switch it on in `/config`. Several features send text off your machine or cost money, so each one waits for your opt-in.

The pack never polls any vendor's usage or quota endpoint, never reuses another CLI's OAuth token, and never spoofs a client identity.

## License

Apache-2.0. See [LICENSE](LICENSE) and [NOTICE](NOTICE).
