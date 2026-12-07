# shellcheck shell=bash
# The shell the Ghostty workspace's bin/ scripts share: its tmux servers, its
# settings, its log, its state, and closing a tab. Each script sources it
# from beside its own real path; it needs nothing outside ghostty/. Nothing
# here runs another program as it's sourced.
#
# Each Ghostty window runs an outer tmux (layout.conf) that lays the window
# out: btop on top and the tab session below. The tab session is a second
# tmux (tmux.conf) inside that pane. tmux sizes panes exactly; Ghostty's own
# splits can't be sized from a script, since its global keybinds act on every
# split of every window.

# The config folder this file is in, through the links install makes.
GHOSTTY_CONF=$(readlink -f "${BASH_SOURCE[0]}")
GHOSTTY_CONF=${GHOSTTY_CONF%/bin/*}

# The two servers' sockets, which tests move so they never touch the real
# ones. Dominus finds Claude's tabs on the tab server by the same name.
GL_LAYOUT_SOCKET=${GHOSTTY_LAYOUT_SOCKET:-ghostty-layout}
GL_TABS_SOCKET=${GHOSTTY_TABS_SOCKET:-ghostty}
# Per-login state (which windows are laid out), and the logs.
GL_RUN=${XDG_RUNTIME_DIR:-/tmp}/ghostty-layout
GL_LOGS=${GHOSTTY_LOG_DIR:-${XDG_STATE_HOME:-$HOME/.local/state}/ghostty-layout/logs}
GL_COMPONENT=${0##*/}
GL_COMPONENT=${GL_COMPONENT#ghostty-}

layout() {
  tmux -L "$GL_LAYOUT_SOCKET" -f "$GHOSTTY_CONF/layout.conf" "$@"
}

tab_server() {
  tmux -L "$GL_TABS_SOCKET" -f "$GHOSTTY_CONF/tmux.conf" "$@"
}

# ------------------------------------------------------------ log

# gl_log <level> <message> [key value]...: one line in <component>.log, as
# Dominus's logs are written (docs/logging.md): the time, the level, the
# component, a fixed message, then one JSON object. Never to stdout or
# stderr, which are a terminal's here. A value that looks like a number,
# true, false or null is written bare; anything else is a JSON string.
gl_log() {
  local level=$1 message=$2 t stamp json='' key value
  shift 2
  local -A rank=([debug]=10 [info]=20 [warn]=30 [error]=40)
  ((${rank[$level]:-0} >= ${rank[${GHOSTTY_LOG_LEVEL:-info}]:-20})) || return 0
  t=${EPOCHREALTIME/[!0-9]/.}
  TZ=UTC printf -v stamp '%(%Y-%m-%dT%H:%M:%S)T' "${t%.*}"
  while (($# >= 2)); do
    key=$1 value=$2
    shift 2
    if [[ ! $value =~ ^-?(0|[1-9][0-9]*)(\.[0-9]+)?$ && $value != true && $value != false && $value != null ]]; then
      value=${value//\\/\\\\}
      value=${value//\"/\\\"}
      value=${value//$'\n'/\\n}
      value=${value//[$'\x01'-$'\x1f']/}
      value="\"$value\""
    fi
    json+="${json:+,}\"$key\":$value"
  done
  {
    mkdir -p "$GL_LOGS" &&
      printf '%s.%sZ %s %s: %s {%s}\n' "$stamp" "${t#*.}" "${level^^}" "$GL_COMPONENT" "$message" "$json" | cut -c1-4000 >>"$GL_LOGS/$GL_COMPONENT.log"
  } 2>/dev/null
  return 0
}

# ------------------------------------------------------------ settings

# workspace_setting <name> <fallback>: GHOSTTY_<name> from the environment,
# else from ~/.config/ghostty/layout.env (install's walkthrough writes the
# header answer there), else the fallback. The file is read, never sourced.
workspace_setting() {
  local var=GHOSTTY_$1 line value='' file=${XDG_CONFIG_HOME:-$HOME/.config}/ghostty/layout.env
  if [[ -n ${!var:-} ]]; then
    printf '%s\n' "${!var}"
    return
  fi
  if [[ -r $file ]]; then
    while IFS= read -r line; do
      [[ $line =~ ^[[:space:]]*$var=([^[:space:]]*)[[:space:]]*$ ]] && value=${BASH_REMATCH[1]}
    done <"$file"
  fi
  printf '%s\n' "${value:-$2}"
}

top_rows() {
  local rows
  rows=$(workspace_setting TOP_ROWS 10)
  [[ $rows =~ ^[0-9]+$ ]] && ((rows >= 4 && rows <= 30)) || rows=10
  echo "$rows"
}

# ------------------------------------------------------------ windows

# session_window <session> <prefix>: sets WIN to the window number of a
# session named <prefix><n> (ghostty-3, layout-3), and fails for any other.
session_window() {
  WIN=${1#"$2"}
  [[ $WIN =~ ^[0-9]+$ ]]
}

# One state folder per Ghostty process, so a restart starts clean. The first
# call for a new process removes the folders of those no longer running.
state_dir() {
  local pid old dir
  pid=$(pgrep -o -x ghostty) || return 1
  dir="$GL_RUN/$pid"
  if [[ ! -d $dir ]]; then
    for old in "$GL_RUN"/*/; do
      old=${old%/}
      [[ ${old##*/} =~ ^[0-9]+$ && ! -e /proc/${old##*/} ]] || continue
      rm -rf -- "$old" 2>/dev/null || gl_log warn "state dir not removed" path "$old"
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
  ((status == 0)) || gl_log error "gdbus introspect failed" exit "$status"
}

# pane_failed <status> <pane> <win>: returns <status>, so the caller's bare
# return passes tmux's failure on.
pane_failed() {
  gl_log error "pane not opened" exit "$1" pane "$2" win "$3"
  return "$1"
}

# ------------------------------------------------------------ tabs

# close_tab <tabs> <tab> [keep]: closes tab <tab> of tab session <tabs> (its
# number or window id; the active tab when empty), from every session that
# links it. A workspace (ghostty-<win>) left with no tab ends and takes its
# window with it (run_tabs in ghostty-surface). That's wanted only from the
# workspace itself: from anywhere else, or with keep, the workspace gets a
# fresh tab in the same folder first.
close_tab() {
  local tabs=$1 tab=$2 keep=${3:-} id path session count
  # Looked up in the session's own list, not through display -t: tmux
  # resolves a window id that isn't there to the session's active window, so
  # a tab closed meanwhile would take the active one with it.
  read -r id path < <(tab_server list-windows -t "=$tabs" -F '#{window_index} #{window_id} #{window_active} #{pane_current_path}' 2>/dev/null |
    awk -v tab="$tab" '(tab == "" && $3 == 1) || (tab != "" && ($1 == tab || $2 == tab)) { id = $2; sub(/^[^ ]+ [^ ]+ [^ ]+ /, ""); print id, $0; exit }')
  # A tab that isn't there is no error: the key just does nothing.
  [[ -n $id ]] || return 0
  while read -r session count; do
    session_window "$session" ghostty- || continue
    ((count == 1)) || continue
    [[ -z $keep && $session == "$tabs" ]] && continue
    if ! tab_server new-window -d -t "=$session:" -c "${path:-$HOME}"; then
      gl_log error "tab not closed" id "$id" session "$session" reason "workspace tab not opened"
      return 1
    fi
    gl_log info "workspace kept open" id "$id" session "$session"
  done < <(tab_server list-windows -a -F '#{window_id} #{session_name} #{session_windows}' 2>/dev/null |
    awk -v id="$id" '$1 == id { print $2, $3 }')
  tab_server kill-window -t "$id"
}
