# shellcheck shell=bash
# The layout of a Ghostty window: its sizes, its viewer and its hub, and
# which windows Ghostty has. Sourced through ghostty-lib.sh, after core.sh.
#
# Each Ghostty window runs an outer tmux (layout.conf) that lays the window
# out: btop on top, the viewer on the left and the tab session on the right.
# The tab session is a second tmux (tmux.conf) inside that pane. tmux sizes
# panes exactly; Ghostty's own splits can't be sized from a script, since its
# global keybinds act on every split of every window.

rail_cols() { setting layout.railCols GHOSTTY_RAIL_COLS 6; }
top_rows() { setting layout.topRows GHOSTTY_TOP_ROWS 10; }

# One state folder per Ghostty process, so a restart starts clean. The first
# call for a new process removes the folders of those no longer running.
state_dir() {
  local pid old
  pid=$(pgrep -o -x ghostty) || return 1
  local root="$AH_LAYOUT_RUN"
  local dir="$root/$pid"
  if [[ ! -d $dir ]]; then
    for old in "$root"/*/; do
      old=${old%/}
      [[ ${old##*/} =~ ^[0-9]+$ && ! -e /proc/${old##*/} ]] || continue
      rm -rf -- "$old" 2>/dev/null || ah_log warn "$AH_COMPONENT" "state dir not removed" path "$old"
    done
  fi
  mkdir -p "$dir" && echo "$dir"
}

# Ghostty's window numbers, from its D-Bus objects.
windows() {
  gdbus introspect --session --dest com.mitchellh.ghostty \
    --object-path /com/mitchellh/ghostty/window 2>/dev/null |
    sed -n 's/^ *node \([0-9][0-9]*\) .*/\1/p' | sort -n
  local status=${PIPESTATUS[0]}
  ((status == 0)) || ah_log error "$AH_COMPONENT" "gdbus introspect failed" exit "$status"
}

# window_lock <win> <what>: holds a lock on <what> in window <win> until the
# script exits. A double press can run a run-shell -b script twice at once,
# and both would act on what they saw before the other's change (two
# viewers). The second waits, and goes on regardless after 5s or without flock.
window_lock() {
  local dir="$AH_LAYOUT_RUN"
  mkdir -p "$dir" 2>/dev/null && exec {WINDOW_LOCK_FD}>"$dir/$2-$1.lock" &&
    flock -w 5 "$WINDOW_LOCK_FD" 2>/dev/null && return 0
  ah_log warn "$AH_COMPONENT" "window not locked" win "$1" lock "$2"
}

# Adds the agent hub to window <win>'s outer session: the rail down the left
# of the workspace, and a second tmux window, hub, with its own rail and the
# hub itself. The rail's work and hub buttons, and Ctrl+Shift+W, A and B,
# switch between the two (layout.conf).
add_hub() {
  local win=$1 session="layout-$1" cols rows tabs top rail hub hub_rail
  # The workspace window is "work", rail or not: Ctrl+Shift+X closes the
  # window from its last tab there (layout.conf's User1).
  tabs=$(layout show -t "$session" -v @tabs 2>/dev/null) && layout rename-window -t "$tabs" work
  [[ ${GHOSTTY_RAIL:-1} == 0 ]] && return 0
  cols=$(rail_cols)
  rows=$(top_rows)
  local had pane
  had=$(layout show -t "$session" -v @hub 2>/dev/null)
  if [[ -n $had ]]; then
    # tmux's display exits 0 and prints nothing for a pane that's gone, so
    # what it prints is what says the hub is still there.
    [[ $(layout display -p -t "$had" '#{pane_id}' 2>/dev/null) == "$had" ]] && return 0
    # @hub names a pane that's gone (a start that failed, its window
    # closed): what's left of that hub goes, rails and all, and it's built
    # again, so `ghostty-hub setup` repairs the window as it says.
    layout set -u -t "$session" @hub
    layout kill-window -t "$session:hub" 2>/dev/null
    for pane in $(layout list-panes -s -t "$session" -F '#{pane_id} #{@rail}' 2>/dev/null | awk '$2 == 1 { print $1 }'); do
      layout kill-pane -t "$pane"
    done
  fi
  tabs=$(layout show -t "$session" -v @tabs 2>/dev/null) || return
  # Quoted for the sh -c tmux runs a command through: a checkout whose path
  # has a space still starts.
  local bin
  bin=$(printf '%q' "$GHOSTTY_CONF/bin/ghostty-hub")
  rail=$(layout split-window -d -h -b -f -l "$cols" -t "$tabs" -P -F '#{pane_id}' \
    "$bin rail $win work") || { pane_failed "$?" rail "$win"; return; }
  layout set -p -t "$rail" @rail 1
  hub=$(layout new-window -d -t "$session:" -n hub -P -F '#{pane_id}' "$bin hub $win") ||
    { pane_failed "$?" hub "$win"; return; }
  layout set -p -t "$hub" @hub 1
  hub_rail=$(layout split-window -d -h -b -f -l "$cols" -t "$hub" -P -F '#{pane_id}' \
    "$bin rail $win hub") || { pane_failed "$?" 'hub rail' "$win"; return; }
  layout set -p -t "$hub_rail" @rail 1
  layout set -t "$session" @hub "$hub"
  # tmux shares a resize out between the panes; this puts btop's height and
  # the rails' width back after one.
  top=$(layout list-panes -s -t "$session" -F '#{pane_id} #{@top}' | awk '$2 == 1 { print $1; exit }')
  layout set-hook -t "$session" window-resized \
    "${top:+resize-pane -t $top -y $rows ; }resize-pane -t $rail -x $cols ; resize-pane -t $hub_rail -x $cols"
}

# pane_failed <status> <pane> <win>: returns <status>, so the caller's bare
# return passes tmux's failure on.
pane_failed() {
  ah_log error "$AH_COMPONENT" "pane not opened" exit "$1" pane "$2" win "$3"
  return "$1"
}
