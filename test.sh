#!/usr/bin/env bash
set -uo pipefail

cd "$(dirname "$0")" || exit 1
ROOT=$PWD
# shellcheck source=backend/bin/lib/node.sh
source "$ROOT/backend/bin/lib/node.sh"
if NODE=$(usable_node); then
  PATH="${NODE%/*}:$PATH"
else
  node_missing test.sh >&2
fi
at_once=()
if [[ ${CI:-} != true ]]; then
  renice -n 10 $$ >/dev/null 2>&1 # the user's apps come first
  workers=$(($(nproc) / 4)) # slow on purpose: many agents test at once, and more made the computer lag
  at_once=(--test-concurrency=$((workers > 2 ? workers : 2)))
fi

while IFS= read -r name; do
  case $name in
    PATH | USER | LOGNAME | SHELL | TERM | COLORTERM | COLUMNS | FORCE_COLOR | NO_COLOR | TMPDIR | CI | GITHUB_ACTIONS | SANDBOX_RUNTIME) ;;
    DESKTOP_SHARD | DESKTOP_TEST_LOG | LAYOUT_SIZES | DOMINUS_PROPERTY_SEED | DOMINUS_PROPERTY_TIMES | DOMINUS_CHAOS_CASE) ;;
    *) unset "$name" 2>/dev/null ;;
  esac
done < <(compgen -e)
# shellcheck source=tests/run-folder.sh
source "$ROOT/tests/run-folder.sh"
trap end_run EXIT
begin_run || exit 1
mkdir -p "$WORK/home" "$WORK/logs"
mkdir -m 700 "$WORK/run"
export LANG=C.UTF-8 TZ=UTC
export HOME=$WORK/home XDG_RUNTIME_DIR=$WORK/run
export AGENT_HUB_LOG_DIR=$WORK/logs
export AGENT_HUB_PROMPTS=$WORK/prompts
export AGENT_HUB_SETTINGS=$WORK/settings.json
export DOMINUS_TEST_ENV_SLOTS=$WORK/test-env-slots
export DOMINUS_FAILED_TESTS=$WORK/failed

run_tests() {
  (owned node --test "${at_once[@]}" --import="$ROOT/tests/leftovers.mjs" --test-timeout=60000 --test-reporter=spec --test-reporter-destination=stdout \
    --test-reporter="$ROOT/scripts/failed-tests.ts" --test-reporter-destination="$DOMINUS_FAILED_TESTS" "$@")
}
run_cached() { # not for contract: it runs code from new temp folders, so the cache would keep growing
  if [[ ${CI:-} != true && -d $ROOT/node_modules ]]; then
    local -x NODE_COMPILE_CACHE=$ROOT/node_modules/.cache/node-compile
  fi
  run_tests "$@"
}
suite_unit() { run_cached "backend/**/*.test.ts" "install/**/*.test.ts" "desktop/src/**/*.test.ts" "scripts/**/*.test.ts"; }
suite_changed() {
  local tests
  tests=$(node scripts/affected/run.ts "${changed[@]}") || return 1
  if [[ -z $tests ]]; then
    echo "no unit test reaches the changed files"
    return
  fi
  mapfile -t tests <<<"$tests"
  run_cached "${tests[@]}"
}
suite_contract() { run_tests --test-concurrency=4 "$ROOT"/tests/contract/*.test.mjs; }
suite_api() {
  local seen=$WORK/api-seen
  : >"$seen"
  DOMINUS_API_SEEN=$seen run_tests "$ROOT"/tests/e2e/*.test.mjs && node tests/e2e/coverage.mjs "$seen"
}
suite_desktop() {
  if [[ ! -d $ROOT/desktop/node_modules ]]; then
    echo "skip: desktop/node_modules missing (cd desktop && npm ci)"
    [[ ${CI:-} != true ]]
    return
  fi
  (cd "$ROOT/desktop" && owned npm test ${DESKTOP_SHARD:+-- --shard "$DESKTOP_SHARD"})
}
suite_hub() { run_cached "plugins/dominus/**/*.test.ts" "plugins/shared/**/*.test.ts"; }
suite_fuzz() { run_tests --test-concurrency=2 "$ROOT"/tests/fuzz/*.test.mjs; }
suite_property() { run_tests --test-timeout=600000 "{backend,desktop/src,scripts,plugins/dominus}/**/*.property.test.ts"; }
suite_chaos() { run_tests --test-timeout=300000 "$ROOT"/tests/chaos/*.test.mjs; }
suite_model() { run_tests --test-concurrency=1 --test-timeout=1800000 "$ROOT"/tests/model/*.test.mjs; }
suite_mods() {
  if ! command -v claude >/dev/null; then
    echo "skip: claude CLI not found"
    [[ ${CI:-} != true ]]
    return
  fi
  (cd "$ROOT/plugins/diagram-pane" && owned claude plugin test .)
}

changed=()
if [[ ${1:-} == changed ]]; then
  changed=("${@:2}")
  set -- changed
fi

suites=("$@")
[ ${#suites[@]} -eq 0 ] && suites=(unit contract api desktop hub mods)

failed=()
for suite in "${suites[@]}"; do
  case $suite in
    unit | changed | contract | api | desktop | hub | mods | fuzz | property | chaos | model) ;;
    *) echo "unknown suite: $suite (unit, changed, contract, api, desktop, hub, mods, fuzz, property, chaos, model)" >&2; exit 2 ;;
  esac
  echo "== $suite"
  : >"$DOMINUS_FAILED_TESTS"
  if ! "suite_$suite"; then
    failed+=("$suite")
    cat "$DOMINUS_FAILED_TESTS" >>"$WORK/names"
  fi
done

if [ ${#failed[@]} -gt 0 ]; then
  echo "FAILED: ${failed[*]}" >&2
  cat "$WORK/names" >&2
  exit 1
fi
echo "all passed: ${suites[*]}"
