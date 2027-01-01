#!/usr/bin/env bash
set -uo pipefail

cd "$(dirname "$0")/.." || exit 1
# shellcheck source=../backend/bin/lib/node.sh
source backend/bin/lib/node.sh
if ! NODE=$(usable_node); then
  node_missing scripts/check.sh >&2
  exit 1
fi
PATH="${NODE%/*}:$PATH"
[[ ${CI:-} == true ]] || renice -n 10 $$ >/dev/null 2>&1 # the user's apps come first

if [[ ! -d node_modules || ! -d desktop/node_modules ]]; then
  echo "check needs the dev tools in this checkout: run npm run setup" >&2
  exit 1
fi

lower=''
[[ ${1:-} == --lower ]] && scripts/ratchets/may-lower.sh "$PPID" && lower=' -- --lower'

names=(types desktop-types ratchets knip oxlint ast-grep ast-grep-tests links constraints spec)
commands=(
  "npm run --silent typecheck"
  "npm run --silent check --prefix desktop"
  "npm run --silent ratchets$lower"
  "npm run --silent knip"
  "npm run --silent lint:oxlint"
  "npm run --silent lint:ast-grep"
  "npm run --silent test:ast-grep"
  "npm run --silent check:links"
  "npm run --silent constraints -- --check"
  "npm run --silent spec -- --check"
)

out=$(mktemp -d "${TMPDIR:-/tmp}/dominus-check.XXXXXX")
trap 'rm -rf "$out"' EXIT

pids=()
for i in "${!names[@]}"; do
  bash -c "${commands[$i]}" >"$out/${names[$i]}" 2>&1 &
  pids+=($!)
done

failed=()
for i in "${!names[@]}"; do
  wait "${pids[$i]}" && continue
  failed+=("${names[$i]}")
  echo "== ${names[$i]} failed. Run it alone with: ${commands[$i]}"
  cat "$out/${names[$i]}"
done

if [[ ${#failed[@]} -gt 0 ]]; then
  echo "FAILED: ${failed[*]}" >&2
  exit 1
fi
echo "ok: ${names[*]}"
