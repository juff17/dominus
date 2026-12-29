#!/usr/bin/env bash
set -euo pipefail

desktop_paths='^(desktop/|tests/e2e/world\.mjs$|test\.sh$|scripts/failed-tests\.ts$|scripts/ci-[a-z-]+\.(sh|mjs)$|\.github/workflows/tests\.yml$)'
windows_paths='^(desktop/src/main/|desktop/tests/(compositor\.sh|harness\.mjs|popout\.test\.mjs|tray.*|windows.*)$|scripts/ci-apt\.sh$|\.github/workflows/tests\.yml$)'

out=${GITHUB_OUTPUT:-/dev/stdout}
say() { printf 'desktop=%s\nwindows=%s\n' "$1" "$2" >>"$out"; }

if [[ ${EVENT:-} == schedule || ${EVENT:-} == workflow_dispatch ]]; then
  say true true
  exit 0
fi
if [[ -z ${BASE_SHA:-} || $BASE_SHA =~ ^0+$ ]] || ! git cat-file -e "$BASE_SHA^{commit}" 2>/dev/null; then
  say true true
  exit 0
fi

changed=$(git diff --name-only "$BASE_SHA" "${HEAD_SHA:-HEAD}")
desktop=false
windows=false
grep -qE "$desktop_paths" <<<"$changed" && desktop=true
grep -qE "$windows_paths" <<<"$changed" && windows=true
if [[ $desktop == false ]]; then
  if ! app=$(node "$(dirname "$0")/ci-app-files.mjs"); then
    desktop=true
  elif [[ -n $app ]] && grep -qxFf <(printf '%s\n' "$app") <<<"$changed"; then
    desktop=true
  fi
fi
say "$desktop" "$windows"
