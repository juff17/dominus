#!/usr/bin/env bash
# Fails when a plugin's own files are staged but its version isn't changed.
# Claude Code's `plugin update` keeps the installed copy while the version
# stays the same, so a new hook, skill or script would never reach a session:
# the hub plugin's approval guard sat uninstalled for days that way.
#   tests/plugin-version.sh        the staged change (pre-commit)
set -uo pipefail
cd "$(dirname "$0")/.." || exit 1
version() { sed -n 's/.*"version": *"\([^"]*\)".*/\1/p'; }
status=0
for plugin in plugins/dominus plugins/diagram-pane; do
  manifest=$plugin/.claude-plugin/plugin.json
  # Its skills are markdown too, so only the README is left out.
  changed=$(git diff --cached --name-only -- "$plugin" ":(exclude)$plugin/tests" ":(exclude)$plugin/evals" ":(exclude)$manifest" ":(exclude)$plugin/README.md" | head -1)
  [[ -n $changed ]] || continue
  was=$(git show "HEAD:$manifest" 2>/dev/null | version)
  now=$(git show ":$manifest" 2>/dev/null | version)
  if [[ -n $was && $was == "$now" ]]; then
    echo "$plugin changed ($changed) but $manifest still says $now: raise its version, or Claude Code keeps the copy it installed" >&2
    status=1
  fi
done
exit $status
