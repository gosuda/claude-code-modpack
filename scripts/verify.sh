#!/usr/bin/env bash
# Checks the pack: vendored files, manifest, manifest-vs-code drift, types, tests, refused constructs.
# Needs claude, bun, sha256sum, GNU grep (-P) and, when .claude-plugin/types/ is missing, tmux.
set -euo pipefail

root=$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)
cd "$root"

# Every claude run gets a throwaway config folder and drops the variables a
# parent Claude Code session passes down, so no check reads or writes the
# user's own settings.
scratch=$(mktemp -d)
socket="modpack-verify-$$"
cleanup() {
  tmux -L "$socket" kill-server 2>/dev/null || true
  rm -f "${TMUX_TMPDIR:-/tmp}/tmux-$(id -u)/$socket"
  rm -rf "$scratch"
}
trap cleanup EXIT
printf '{}\n' >"$scratch/settings.json"
bun -e 'await Bun.write(process.argv[1], JSON.stringify({ hasCompletedOnboarding: true, theme: "dark", projects: { [process.argv[2]]: { hasTrustDialogAccepted: true } } }))' \
  "$scratch/.claude.json" "$root"
sandbox=(
  env
  -u CLAUDE_CODE_PLUGIN_DIRS -u DISABLE_NON_ESSENTIAL_MODEL_CALLS -u CLAUDE_CODE_CHILD_SESSION
  -u CLAUDE_CODE_SESSION_ID -u CLAUDE_CODE_MESSAGING_SOCKET -u CLAUDE_CODE_MESSAGING_TOKEN
  -u CLAUDE_CODE_CHILD_NOTES_DIR -u CLAUDE_CODE_SESSION_ATTENDED -u CLAUDE_PID -u CLAUDE_CODE_ENTRYPOINT
  -u CLAUDE_CODE_EXECPATH -u CLAUDE_AUTO_BACKGROUND_TASKS -u CLAUDE_CODE_ATTRIBUTION_HEADER -u CLAUDECODE
  CLAUDE_CONFIG_DIR="$scratch"
)

"${sandbox[@]}" claude --version

echo '== vendored files (hooks/vendor/SHA256SUMS)'
sha256sum --check --strict --quiet hooks/vendor/SHA256SUMS
# The list names every vendored file and nothing else, so no file goes unchecked.
listed=$(sed 's/^[0-9a-f]\{64\}  //' hooks/vendor/SHA256SUMS | sort)
present=$(find hooks/vendor -type f ! -name SHA256SUMS | sort)
if [ "$listed" != "$present" ]; then
  echo 'hooks/vendor/SHA256SUMS does not list exactly the files in hooks/vendor:' >&2
  diff <(printf '%s\n' "$listed") <(printf '%s\n' "$present") >&2 || true
  exit 1
fi
echo 'ok'

echo '== claude plugin validate'
"${sandbox[@]}" claude plugin validate "$root"

echo '== drift check'
bun scripts/drift.ts

if [ ! -f .claude-plugin/types/tsconfig.json ]; then
  # Only an interactive --plugin-dir load lays the engine types (docs/spikes.md, S5).
  echo '== laying the engine types'
  printf -v session '%q ' "${sandbox[@]}" claude --plugin-dir "$root"
  tmux -L "$socket" new-session -d -x 200 -y 50 -c "$root" "$session"
  for _ in $(seq 60); do
    [ -f .claude-plugin/types/tsconfig.json ] && break
    sleep 1
  done
  tmux -L "$socket" kill-server 2>/dev/null || true
  if [ ! -f .claude-plugin/types/tsconfig.json ]; then
    echo 'the engine laid no types in 60 s' >&2
    exit 1
  fi
fi

echo '== tsc (TypeScript 5.9.3)'
bunx -p typescript@5.9.3 tsc -p .

echo '== claude plugin test'
"${sandbox[@]}" claude plugin test "$root"

echo '== refused constructs: any, non-null !, as unknown as'
refused='^(?!\s*(?://|\*|/\*)).*(?:(?:[:<,|&(]\s*|=\s+|\b(?:as|keyof|extends)\s+)any(?![\w$])|[\w$)\]]!(?=[.\[),;:}]|$)|\bas\s+unknown\s+as\b)'
status=0
grep -rnP --include='*.ts' --include='*.tsx' --include='*.mts' --exclude-dir=vendor "$refused" hooks tests || status=$?
case $status in
  0) echo 'refused constructs found above' >&2; exit 1 ;;
  1) echo 'none' ;;
  *) echo "grep failed with exit $status" >&2; exit 1 ;;
esac

echo 'verify ok'
