#!/usr/bin/env bash
set -euo pipefail

LOCAL=https://localhost:8443
ROOT=$HOME/.local/share/dominus
ENV_FILE=$HOME/.config/dominus/.env
API=$XDG_RUNTIME_DIR/agent-hub/api.sock
LOGS=$HOME/.local/state/agent-hub/logs
STEP_LIMIT=10m

say() { printf -- '-> %s\n' "$*"; }
fail() {
  printf 'FAIL %s\n' "$*" >&2
  exit 1
}

on_exit() {
  local code=$?
  ((code)) || return 0
  if [[ -s $HOME/step.log ]]; then
    printf 'The last step printed:\n' >&2
    tail -n 60 "$HOME/step.log" >&2
  fi
  if [[ -s $HOME/dominusd.log ]]; then
    printf 'dominusd printed:\n' >&2
    tail -n 40 "$HOME/dominusd.log" >&2
  fi
  if [[ -d $LOGS ]]; then
    printf "Dominus's last log lines:\n" >&2
    cat "$LOGS"/*.log 2>/dev/null | sort | tail -n 40 >&2
  fi
}
trap on_exit EXIT

step() {
  local what=$1 code=0
  shift
  say "$what"
  timeout "$STEP_LIMIT" bash -euo pipefail -c '"$@"' step "$@" >"$HOME/step.log" 2>&1 || code=$?
  ((code != 124)) || fail "$what: it took longer than $STEP_LIMIT"
  ((code == 0)) || fail "$what (exit $code)"
}

run_installer() { curl -fsSL "$1/install.sh" | DOMINUS_LATEST_URL=$1/latest.json bash -s -- --yes; }

in_use() {
  local want=$1 now
  now=$(dominus version | sed -n 's/^in use: *//p') || fail "dominus version doesn't run on $want"
  [[ $now == "$want" && $(readlink "$ROOT/current") == "versions/$want" ]] || fail "$want should be in use, not ${now:-nothing}"
}

dominusd_runs() {
  local want=$1 answer=''
  pgrep -f daemon/dominusd.ts >/dev/null || setsid "$ROOT/current/backend/bin/dominusd" </dev/null >"$HOME/dominusd.log" 2>&1 &
  for _ in $(seq 60); do
    curl -fsS --max-time 5 --unix-socket "$API" http://localhost/v1/health >/dev/null 2>&1 && break
    sleep 0.5
  done
  answer=$(dominus version | sed -n 's/^dominusd: *//p') || fail "dominus version doesn't run on $want"
  [[ -n $answer && $answer != "not running"* && $answer != answered* ]] || fail "dominusd $want doesn't start: ${answer:-no answer}"
  readlink -f "/proc/$(cat "$XDG_RUNTIME_DIR/agent-hub/dominusd.pid")/exe" | grep -qF "/versions/$want/" || fail "dominusd still runs another version than $want"
}

plugins_there() {
  local list id want
  list=$(claude plugin list --json) || fail "claude plugin list doesn't run"
  for id in dominus@dominus diagram-pane@dominus; do
    want=$(jq -er .version "$ROOT/current/plugins/${id%@*}/.claude-plugin/plugin.json") || fail "this release has no $id plugin"
    jq -e --arg id "$id" --arg want "$want" 'any(.[]; .id == $id and .enabled and .version == $want)' <<<"$list" >/dev/null ||
      fail "the $id plugin should be on at $want: $(jq -c --arg id "$id" 'map(select(.id == $id) | {version, enabled})' <<<"$list")"
  done
  for id in pr-review-toolkit@claude-plugins-official playwright@claude-plugins-official; do
    jq -e --arg id "$id" 'any(.[]; .id == $id)' <<<"$list" >/dev/null || fail "the $id plugin isn't installed"
  done
}

dominusd_build() { dominus version | sed -n 's/^dominusd: *//p'; }

app_replaces_older() {
  say "Open the app beside dominusd $PREVIOUS"
  local dominusds=''
  pkill -f daemon/dominusd.ts || true
  for _ in $(seq 60); do
    pgrep -f daemon/dominusd.ts >/dev/null || break
    sleep 0.5
  done
  setsid "$ROOT/versions/$PREVIOUS/backend/bin/dominusd" </dev/null >"$HOME/dominusd.log" 2>&1 &
  for _ in $(seq 60); do
    [[ $(dominusd_build) == "$PREVIOUS" ]] && break
    sleep 0.5
  done
  [[ $(dominusd_build) == "$PREVIOUS" ]] || fail "dominusd $PREVIOUS doesn't start beside $VERSION"
  DOMINUS_REPO=$ROOT/current setsid xvfb-run --auto-servernum "$ROOT/current/desktop/electron/electron" --no-sandbox --disable-gpu "$ROOT/current/desktop/app" </dev/null >"$HOME/step.log" 2>&1 &
  for _ in $(seq 120); do
    dominusds=$(pgrep -fc daemon/dominusd.ts || true)
    [[ $(dominusd_build) == "$VERSION" && $dominusds == 1 ]] && break
    sleep 0.5
  done
  [[ $(dominusd_build) == "$VERSION" && $dominusds == 1 ]] || fail "the app should have put dominusd $VERSION in place of $PREVIOUS, not $(dominusd_build) ($dominusds running)"
  pkill -f 'electron --no-sandbox' || fail "the app didn't stay open"
}

data() { "$ROOT/current/node/bin/node" /test/data.mjs "$1" "$HOME/before" "$ROOT/current" "$ENV_FILE" || fail "$2"; }

install_pass() {
  step "Install $VERSION with its one-line installer" run_installer "$LOCAL"
  if grep -q 'Install these yourself first' "$HOME/step.log"; then fail "apt has no package for something the installer needs"; fi
  in_use "$VERSION"
  dominusd_runs "$VERSION"
  plugins_there
  [[ -x $ROOT/current/desktop/electron/electron && -f $HOME/.local/share/applications/dominus.desktop ]] || fail "the desktop app isn't in the app menu"
  step "Install it again" "$ROOT/current/install.sh" --yes
  grep -q '^Nothing to install' "$HOME/step.log" || fail "a second install still finds something to install"
  in_use "$VERSION"
  if grep -h ' ERROR ' "$LOGS"/*.log >&2; then fail "Dominus logged errors"; fi
}

upgrade_pass() {
  step "Install $PREVIOUS from GitHub" run_installer "https://github.com/$SLUG/releases/download/v$PREVIOUS"
  in_use "$PREVIOUS"
  dominusd_runs "$PREVIOUS"
  say "Change settings, add todos and write a .env"
  data seed "couldn't put the data in place"

  step "dominus update to $VERSION" env DOMINUS_LATEST_URL=$LOCAL/latest.json dominus update
  in_use "$VERSION"
  dominusd_runs "$VERSION"
  plugins_there
  data upgraded "the upgrade changed the user's data"
  data use "couldn't add a todo after the upgrade"
  app_replaces_older
  data upgraded "replacing an older dominusd changed the user's data"

  step "dominus rollback to $PREVIOUS" dominus rollback
  in_use "$PREVIOUS"
  dominusd_runs "$PREVIOUS"
  plugins_there
  data rolled-back "the rollback changed the user's data"

  step "dominus update to $VERSION again" env DOMINUS_LATEST_URL=$LOCAL/latest.json dominus update
  in_use "$VERSION"
  dominusd_runs "$VERSION"
  data upgraded "updating again after a rollback changed the user's data"
}

install_claude() { curl -fsSL https://claude.ai/install.sh | bash; }
export -f run_installer install_claude
step "Install Claude Code" install_claude
case $1 in
  install) install_pass ;;
  upgrade) upgrade_pass ;;
  *) fail "no such pass: $1" ;;
esac
say "$1 passed"
