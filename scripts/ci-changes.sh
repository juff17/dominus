#!/usr/bin/env bash
set -euo pipefail

desktop_paths='^(desktop/|tests/e2e/world\.mjs$|test\.sh$|scripts/ci-changes\.sh$|\.github/workflows/tests\.yml$)'

out=${GITHUB_OUTPUT:-/dev/stdout}
if [[ -z ${BASE_SHA:-} || $BASE_SHA =~ ^0+$ ]] || ! git cat-file -e "$BASE_SHA^{commit}" 2>/dev/null; then
  echo "desktop=true" >>"$out"
  exit 0
fi

changed=$(git diff --name-only "$BASE_SHA" "${HEAD_SHA:-HEAD}")
if grep -qE "$desktop_paths" <<<"$changed"; then
  echo "desktop=true" >>"$out"
else
  echo "desktop=false" >>"$out"
fi
