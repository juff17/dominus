#!/usr/bin/env bash
# Runs a command on a private X display, so the app's window never opens on
# your desktop. Xvfb listens on TCP only, with no socket in /tmp. Xvfb needs
# a lock file in /tmp unless it runs as root; where /tmp is read-only (some
# sandboxes) it can't start, and the command runs with no display at all:
# the tests then run Electron headless and take no screenshots.
#   tests/xvfb.sh node --test tests/
set -euo pipefail
unset WAYLAND_DISPLAY

if ! command -v Xvfb >/dev/null || { [[ ! -w /tmp ]] && [[ $EUID -ne 0 ]]; }; then
  echo "xvfb.sh: no Xvfb here; running headless, without screenshots" >&2
  unset DISPLAY
  exec "$@"
fi

x=
for _ in $(seq 5); do
  n=$((100 + RANDOM % 400))
  Xvfb ":$n" -nolisten unix -listen tcp -ac -screen 0 1600x1000x24 >/dev/null 2>&1 &
  x=$!
  for _ in $(seq 50); do
    if xdpyinfo -display "localhost:$n" >/dev/null 2>&1; then break 2; fi
    if ! kill -0 "$x" 2>/dev/null; then break; fi
    sleep 0.1
  done
  kill "$x" 2>/dev/null || true
  x=
done
if [[ -z $x ]]; then
  echo "xvfb.sh: Xvfb would not start; running headless, without screenshots" >&2
  unset DISPLAY
  exec "$@"
fi
trap 'kill "$x" 2>/dev/null || true' EXIT
DISPLAY="localhost:$n" "$@"
