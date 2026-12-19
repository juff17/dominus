#!/usr/bin/env bash
set -euo pipefail

cd "$(dirname "$0")/.."
kinds=("$@")
((${#kinds[@]})) || kinds=(gnome kde)
code=0
for kind in "${kinds[@]}"; do
  echo "== windows on $kind"
  tests/compositor.sh "$kind" node --test --test-concurrency=1 --test-timeout=300000 tests/windows.test.mjs tests/popout.test.mjs tests/tray.test.mjs || code=1
done
exit "$code"
