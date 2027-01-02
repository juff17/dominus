#!/usr/bin/env bash
set -euo pipefail
ulimit -c 0
unset WAYLAND_DISPLAY
# shellcheck source=../../tests/run-folder.sh
source "$(dirname "${BASH_SOURCE[0]}")/../../tests/run-folder.sh"
trap end_run EXIT
begin_run

if ! command -v Xvfb >/dev/null || { [[ ! -w /tmp ]] && [[ $EUID -ne 0 ]]; }; then
  echo "xvfb.sh: no Xvfb here; running headless, without screenshots" >&2
  unset DISPLAY
  (owned "$@")
  exit
fi

x=
n=
chosen=$(mktemp)
trap 'rm -f "$chosen"; [[ -z $x ]] || kill "$x" 2>/dev/null || true; end_run' EXIT
for _ in $(seq 5); do
  : >"$chosen"
  owned Xvfb -displayfd 5 -nolisten unix -listen tcp -ac -screen 0 1600x1000x24 5>"$chosen" >/dev/null 2>&1 &
  x=$!
  for _ in $(seq 100); do
    n=$(<"$chosen")
    if [[ -n $n ]] && xdpyinfo -display "localhost:$n" >/dev/null 2>&1; then break 2; fi
    if ! kill -0 "$x" 2>/dev/null; then break; fi
    sleep 0.1
  done
  kill "$x" 2>/dev/null || true
  x=
done
if [[ -z $x ]]; then
  echo "xvfb.sh: Xvfb would not start; running headless, without screenshots" >&2
  rm -f "$chosen"
  unset DISPLAY
  (owned "$@")
  exit
fi
export DISPLAY=localhost:$n
(owned "$@")
