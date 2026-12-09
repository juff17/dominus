# shellcheck shell=bash

GHOSTTY_CONF=$(readlink -f "${BASH_SOURCE[0]}")
GHOSTTY_CONF=${GHOSTTY_CONF%/bin/*}

GL_LAYOUT_SOCKET=${GHOSTTY_LAYOUT_SOCKET:-ghostty-layout}
GL_TABS_SOCKET=${GHOSTTY_TABS_SOCKET:-ghostty}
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

session_window() {
  WIN=${1#"$2"}
  [[ $WIN =~ ^[0-9]+$ ]]
}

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

windows() {
  gdbus introspect --session --dest com.mitchellh.ghostty \
    --object-path /com/mitchellh/ghostty/window 2>/dev/null |
    sed -n 's/^ *node \([0-9][0-9]*\) .*/\1/p' | sort -n
  local status=${PIPESTATUS[0]}
  ((status == 0)) || gl_log error "gdbus introspect failed" exit "$status"
}

pane_failed() {
  gl_log error "pane not opened" exit "$1" pane "$2" win "$3"
  return "$1"
}

close_tab() {
  local tabs=$1 tab=$2 keep=${3:-} id path session count
  read -r id path < <(tab_server list-windows -t "=$tabs" -F '#{window_index} #{window_id} #{window_active} #{pane_current_path}' 2>/dev/null |
    awk -v tab="$tab" '(tab == "" && $3 == 1) || (tab != "" && ($1 == tab || $2 == tab)) { id = $2; sub(/^[^ ]+ [^ ]+ [^ ]+ /, ""); print id, $0; exit }')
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
