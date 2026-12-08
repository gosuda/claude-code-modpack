# Agent instructions

Before any work on this repository, read the latest version of the Claude Code mods documentation: https://code.claude.com/docs/en/plugins/mods. Fetch it again each session; do not rely on a copy or on memory, because the mod API changes between Claude Code releases.

## Versioning

An installed pack updates only when `version` in `.claude-plugin/plugin.json` changes: `claude plugin update` compares that string and ignores new commits. So every pull request that changes what an installed pack does bumps the version once, by [SemVer](https://semver.org):

- MAJOR: an incompatible change, such as removing or renaming a `/config` field, a command or a tool, or changing what an existing setting means. While the major version is 0, bump MINOR for these instead.
- MINOR: a new feature, setting, command or tool, or a change to what an existing feature shows, sends or asks of Claude, such as its prompt text or a tool's answer.
- PATCH: a fix that changes nothing else.
- No bump: a change only to tests, `docs/`, `scripts/` or the README's wording.

Bump `VERSION` in `hooks/core/features.ts` to the same version; `scripts/drift.ts` fails when the two differ. The user-agent `cc-modpack/<version>` follows it, so update the README and the tests that name it. Leave `docs/spikes.md` alone: its versions record what was observed.
