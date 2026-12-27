#!/usr/bin/env bash
set -uo pipefail

cd "$(dirname "$0")" || exit 1
mapfile -t git_vars < <(git rev-parse --local-env-vars)
unset "${git_vars[@]}"
ROOT=$PWD
# shellcheck disable=SC2046
unset $(git rev-parse --local-env-vars)
# shellcheck source=backend/bin/lib/node.sh
source "$ROOT/backend/bin/lib/node.sh"
if NODE=$(usable_node); then
  PATH="${NODE%/*}:$PATH"
else
  node_missing test.sh >&2
fi
unset CLAUDE_CODE_SESSION_ID DOMINUS_TEST_ENV PLAYWRIGHT_MCP_SECRETS_FILE
TIMEOUT=--test-timeout=60000
AGENT_HUB_LOG_DIR=$(mktemp -d "${TMPDIR:-/tmp}/agent-hub-test-logs.XXXXXX")
export AGENT_HUB_LOG_DIR
export AGENT_HUB_PROMPTS=$AGENT_HUB_LOG_DIR/prompts
export AGENT_HUB_SETTINGS=$AGENT_HUB_LOG_DIR/settings.json
export DOMINUS_TEST_ENV_SLOTS=$AGENT_HUB_LOG_DIR/test-env-slots
trap 'rm -rf "$AGENT_HUB_LOG_DIR"' EXIT

suite_unit() { node --test "$TIMEOUT" "backend/**/*.test.ts" "install/**/*.test.ts" "desktop/src/**/*.test.ts" "scripts/**/*.test.ts"; }
suite_changed() {
  local tests
  mapfile -t tests < <(node scripts/affected/run.ts "${changed[@]}")
  if [ ${#tests[@]} -eq 0 ]; then
    echo "no unit test reaches the changed files"
    return
  fi
  node --test "$TIMEOUT" "${tests[@]}"
}
suite_contract() { node --test "$TIMEOUT" --test-concurrency=4 "$ROOT"/tests/contract/*.test.mjs; }
suite_api() { node --test "$TIMEOUT" "$ROOT"/tests/e2e/*.test.mjs; }
suite_desktop() {
  if [[ ! -d $ROOT/desktop/node_modules ]]; then
    echo "skip: desktop/node_modules missing (cd desktop && npm ci)"
    [[ ${CI:-} != true ]]
    return
  fi
  (cd "$ROOT/desktop" && npm test ${DESKTOP_SHARD:+-- --shard "$DESKTOP_SHARD"})
}
suite_hub() { node --test "$TIMEOUT" "plugins/dominus/**/*.test.ts" "plugins/shared/**/*.test.ts"; }
suite_fuzz() { node --test "$TIMEOUT" --test-concurrency=2 "$ROOT"/tests/fuzz/*.test.mjs; }
suite_property() { node --test --test-timeout=600000 "{backend,desktop/src,scripts,plugins/dominus}/**/*.property.test.ts"; }
suite_mods() {
  if ! command -v claude >/dev/null; then
    echo "skip: claude CLI not found"
    [[ ${CI:-} != true ]]
    return
  fi
  (cd "$ROOT/plugins/diagram-pane" && claude plugin test .)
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
    unit | changed | contract | api | desktop | hub | mods | fuzz | property) ;;
    *) echo "unknown suite: $suite (unit, changed, contract, api, desktop, hub, mods, fuzz, property)" >&2; exit 2 ;;
  esac
  echo "== $suite"
  "suite_$suite" || failed+=("$suite")
done

if [ ${#failed[@]} -gt 0 ]; then
  echo "FAILED: ${failed[*]}" >&2
  exit 1
fi
echo "all passed: ${suites[*]}"
