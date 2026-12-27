#!/usr/bin/env bash
set -euo pipefail

LOCAL=https://localhost:8443
ROOT=$HOME/.local/share/dominus
ENV_FILE=$HOME/.config/dominus/.env
API=$XDG_RUNTIME_DIR/agent-hub/api.sock
LOGS=$HOME/.local/state/agent-hub/logs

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
  if [[ -d $LOGS ]]; then
    printf "Dominus's last log lines:\n" >&2
    cat "$LOGS"/*.log 2>/dev/null | sort | tail -n 40 >&2
  fi
}
trap on_exit EXIT

step() {
  local what=$1
  shift
  say "$what"
  "$@" >"$HOME/step.log" 2>&1 || fail "$what"
}

run_installer() { curl -fsSL "$1/install.sh" | DOMINUS_LATEST_URL=$1/latest.json bash -s -- --yes; }

in_use() {
  local want=$1 now
  now=$(dominus version | sed -n 's/^in use: *//p')
  [[ $now == "$want" && $(readlink "$ROOT/current") == "versions/$want" ]] || fail "$want should be in use, not ${now:-nothing}"
}

dominusd_runs() {
  local want=$1 answer=''
  for _ in $(seq 60); do
    curl -fsS --unix-socket "$API" http://localhost/v1/health >/dev/null 2>&1 && break
    pgrep -f daemon/dominusd.ts >/dev/null || setsid "$ROOT/current/backend/bin/dominusd" </dev/null >/dev/null 2>&1 &
    sleep 0.5
  done
  answer=$(dominus version | sed -n 's/^dominusd: *//p')
  [[ -n $answer && $answer != "not running"* && $answer != answered* ]] || fail "dominusd $want doesn't start: ${answer:-no answer}"
  readlink -f "/proc/$(cat "$XDG_RUNTIME_DIR/agent-hub/dominusd.pid")/exe" | grep -qF "/versions/$want/" || fail "dominusd still runs another version than $want"
}

plugins_there() {
  local list
  list=$(claude plugin list --json)
  for id in dominus@dominus diagram-pane@dominus pr-review-toolkit@claude-plugins-official playwright@claude-plugins-official; do
    jq -e --arg id "$id" 'any(.[]; .id == $id)' <<<"$list" >/dev/null || fail "the $id plugin isn't installed"
  done
}

data() { "$ROOT/current/node/bin/node" /test/data.mjs "$1" "$HOME/before" "$ROOT/current" "$ENV_FILE" || fail "$2"; }

install_pass() {
  step "Install $VERSION with its one-line installer" run_installer "$LOCAL"
  in_use "$VERSION"
  dominusd_runs "$VERSION"
  plugins_there
  [[ -x $ROOT/current/desktop/electron/electron && -f $HOME/.local/share/applications/dominus.desktop ]] || fail "the desktop app isn't in the app menu"
  step "Install it again" "$ROOT/current/install.sh" --yes
  grep -q '^Nothing to install' "$HOME/step.log" || fail "a second install still finds something to install"
  in_use "$VERSION"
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

  step "dominus rollback to $PREVIOUS" dominus rollback
  in_use "$PREVIOUS"
  dominusd_runs "$PREVIOUS"
  data rolled-back "the rollback changed the user's data"
}

install_claude() { curl -fsSL https://claude.ai/install.sh | bash; }
step "Install Claude Code" install_claude
case $1 in
  install) install_pass ;;
  upgrade) upgrade_pass ;;
  *) fail "no such pass: $1" ;;
esac
say "$1 passed"
