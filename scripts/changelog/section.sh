#!/usr/bin/env bash
set -euo pipefail

awk -v want="$1" '
  /^## \[/ { on = index($0, "## [" want "]") == 1; next }
  on' | sed -e '/./,$!d'
