#!/usr/bin/env bash
set -uo pipefail
cd "$(dirname "$0")/.." || exit 1
version() { sed -n 's/.*"version": *"\([^"]*\)".*/\1/p'; }
status=0
for plugin in plugins/dominus plugins/diagram-pane; do
  manifest=$plugin/.claude-plugin/plugin.json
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
