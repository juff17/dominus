#!/usr/bin/env bash
set -euo pipefail

kind=${1:-}
shift || true
case $kind in
  gnome) program=gnome-shell start=(gnome-shell --headless --wayland --no-x11 --virtual-monitor 1600x1000 --wayland-display dominus-test) desktop=GNOME ;;
  kde) program=kwin_wayland start=(kwin_wayland --virtual --width 1600 --height 1000 --no-lockscreen --socket dominus-test) desktop=KDE ;;
  *)
    echo "usage: compositor.sh gnome|kde command..." >&2
    exit 2
    ;;
esac

for need in "$program" dbus-run-session gdbus; do
  command -v "$need" >/dev/null && continue
  if [[ ${CI:-} == true ]]; then
    echo "compositor.sh: $need is missing, and CI must test on $kind" >&2
    exit 1
  fi
  echo "skip: $kind window tests, because $need is not installed"
  exit 0
done

if [[ -z ${DOMINUS_TEST_ROOT:-} ]]; then
  DOMINUS_TEST_ROOT=$(mktemp -d "${TMPDIR:-/tmp}/dominus-$kind.XXXXXX")
  export DOMINUS_TEST_ROOT
  trap 'rm -rf "$DOMINUS_TEST_ROOT"' EXIT
  cat >"$DOMINUS_TEST_ROOT/bus.conf" <<'BUS'
<!DOCTYPE busconfig PUBLIC "-//freedesktop//DTD D-Bus Bus Configuration 1.0//EN" "http://www.freedesktop.org/standards/dbus/1.0/busconfig.dtd">
<busconfig>
  <type>session</type>
  <listen>unix:tmpdir=/tmp</listen>
  <policy context="default">
    <allow send_destination="*" eavesdrop="true"/>
    <allow eavesdrop="true"/>
    <allow own="*"/>
  </policy>
</busconfig>
BUS
  dbus-run-session --config-file "$DOMINUS_TEST_ROOT/bus.conf" -- "$0" "$kind" "$@"
  exit
fi

root=$DOMINUS_TEST_ROOT
mkdir -m 700 "$root/run" "$root/home"
compositor_env=(
  -u WAYLAND_DISPLAY -u DISPLAY
  "HOME=$root/home" "XDG_RUNTIME_DIR=$root/run" "XDG_CURRENT_DESKTOP=$desktop" GSETTINGS_BACKEND=memory
  "XDG_CONFIG_HOME=$root/home/.config" "XDG_CACHE_HOME=$root/home/.cache"
  "XDG_DATA_HOME=$root/home/.local/share" "XDG_STATE_HOME=$root/home/.local/state"
)
env "${compositor_env[@]}" "${start[@]}" >"$root/compositor.log" 2>&1 &
compositor=$!
trap 'kill "$compositor" 2>/dev/null || true; wait "$compositor" 2>/dev/null || true' EXIT

socket=$root/run/dominus-test
for _ in $(seq 300); do
  [[ -S $socket ]] && break
  kill -0 "$compositor" 2>/dev/null || break
  sleep 0.1
done
if [[ ! -S $socket ]]; then
  echo "compositor.sh: $program did not start" >&2
  tail -n 30 "$root/compositor.log" >&2
  exit 1
fi

overview() { gdbus call --session --dest org.gnome.Shell --object-path /org/gnome/Shell --method "org.freedesktop.DBus.Properties.$1" org.gnome.Shell OverviewActive "${@:2}" 2>/dev/null; }
leave_overview() {
  for _ in $(seq 300); do
    grep -q 'GNOME Shell started' "$root/compositor.log" && break
    sleep 0.1
  done
  for _ in $(seq 100); do
    overview Set '<false>' >/dev/null || true
    [[ $(overview Get || true) == *false* ]] && return 0
    sleep 0.1
  done
  echo "compositor.sh: GNOME stayed in its overview, where no window has the focus" >&2
  return 1
}
if [[ $kind == gnome ]]; then leave_overview; fi

code=0
env -u DISPLAY "WAYLAND_DISPLAY=$socket" "DOMINUS_TEST_DESKTOP=$kind" "$@" || code=$?
if ((code != 0)); then
  echo "compositor.sh: the last of $program's log" >&2
  tail -n 15 "$root/compositor.log" >&2
fi
exit "$code"
