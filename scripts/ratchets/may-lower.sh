#!/usr/bin/env bash
set -uo pipefail

[[ -n ${GIT_INDEX_FILE:-} && $GIT_INDEX_FILE != *next-index-* ]] || exit 1

for patch in "${PRE_COMMIT_HOME:-${XDG_CACHE_HOME:-$HOME/.cache}/pre-commit}"/patch*-"$1"; do
  [[ -f $patch ]] && grep -qE '^diff --git .*scripts/ratchets/[a-z-]+\.txt' "$patch" && exit 1
done
exit 0
