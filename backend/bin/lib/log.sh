# shellcheck shell=bash
# The agent hub's logger for bash (docs/logging.md): one line per event,
#   <UTC time> <LEVEL> <component>: <message> <json fields>
# appended to $XDG_STATE_HOME/agent-hub/logs/<component>.log, the same lines
# the Node and Python loggers write. Most calls run no other program, so it's
# cheap on hot paths; it never writes to stdout or stderr.
#
#   source "$DOMINUS_BACKEND/bin/lib/log.sh"
#   ah_log warn tray "poll failed" exit "$status" cmd "$cmd"
#
# Fields are key value pairs. A value that looks like a number, true, false
# or null is written bare; anything else is a JSON string.

AH_LOG_MAX_BYTES=$((1024 * 1024))
# The folders the hub's parts share (core/contract.json), unless whoever
# sourced this has them already.
# shellcheck source=contract.sh
[[ -n ${AH_LOGS:-} ]] || source "${BASH_SOURCE[0]%/*}/contract.sh"

# ah_log_dir: the folder the logs go in, into $REPLY (no subshell, as ah_log
# runs on hot paths).
ah_log_dir() {
  REPLY=$AH_LOGS
}

ah_log_level_ok() {
  local -A rank=([debug]=10 [info]=20 [warn]=30 [error]=40)
  local bar=''
  # An empty subscript is an error bash prints, so an unset level is skipped.
  [[ -n ${AGENT_HUB_LOG_LEVEL:-} ]] && bar=${rank[$AGENT_HUB_LOG_LEVEL]:-}
  [[ -n $bar ]] || { [[ ${AGENT_HUB_DEBUG:-} == 1 ]] && bar=10 || bar=20; }
  ((${rank[$1]:-0} >= bar))
}

# ah_json_string TEXT: TEXT as a quoted JSON string, into $REPLY.
ah_json_string() {
  local s=$1
  s=${s//\\/\\\\}
  s=${s//\"/\\\"}
  s=${s//$'\n'/\\n}
  s=${s//$'\r'/\\r}
  s=${s//$'\t'/\\t}
  s=${s//[$'\x01'-$'\x1f']/}
  REPLY="\"$s\""
}

# ah_log_line LEVEL COMPONENT MESSAGE [KEY VALUE]...: the line, into $REPLY.
ah_log_line() {
  local level=$1 component=$2 message=$3
  shift 3
  # Bash writes it with the locale's decimal point: a comma under de_DE.
  local t=${EPOCHREALTIME/[!0-9]/.} stamp frac json='' key value
  TZ=UTC printf -v stamp '%(%Y-%m-%dT%H:%M:%S)T' "${t%.*}"
  frac=${t#*.}
  while (($# >= 2)); do
    key=$1 value=$2
    shift 2
    if [[ $value =~ ^-?(0|[1-9][0-9]*)(\.[0-9]+)?$ || $value == true || $value == false || $value == null ]]; then
      :
    else
      ah_json_string "$value"
      value=$REPLY
    fi
    ah_json_string "$key"
    json+="${json:+,}$REPLY:$value"
  done
  REPLY="$stamp.${frac:0:3}Z ${level^^} $component: $message {$json}"
}

# The Claude session a line was written under, so it leads back to the
# transcript, unless the call names one itself.
ah_log() {
  ah_log_level_ok "$1" || return 0
  ah_log_dir
  local dir=$REPLY
  local -a args=("$@")
  if [[ -n ${CLAUDE_CODE_SESSION_ID:-} ]]; then
    local i named=''
    for ((i = 3; i < ${#args[@]}; i += 2)); do
      if [[ ${args[i]} == claude_session ]]; then named=1; fi
    done
    if [[ -z $named ]]; then args+=(claude_session "$CLAUDE_CODE_SESSION_ID"); fi
  fi
  ah_log_line "${args[@]}"
  # Inside an agent's sandbox the hub's logs folder is closed: its own
  # scripts log to the folder it was given. Nothing outside the sandbox gets
  # that far, so none of them writes a folder the agent can fill with links.
  ah_log_append "$dir" "$2" ||
    { [[ -n ${AGENT_HUB_SANDBOX_LOG_DIR:-} ]] && ah_log_append "$AGENT_HUB_SANDBOX_LOG_DIR" "$2"; } ||
    true
}

# Appends $REPLY to <dir>/<component>.log; fails when it couldn't.
ah_log_append() {
  local dir=$1 file=$1/$2.log
  {
    [[ -d $dir ]] || mkdir -p "$dir" || return 1
    # Bash can't read a file's size itself, so stat runs on about one write in
    # 64 rather than every one.
    if ((RANDOM % 64 == 0)) && [[ -f $file ]]; then
      local size
      size=$(stat -c %s "$file" 2>/dev/null) || size=0
      ((size > AH_LOG_MAX_BYTES)) && mv -f "$file" "$file.1"
    fi
    # Only a plain file or none: never through a link (an agent could link a
    # log to ~/.zshrc, and this runs outside its sandbox) nor into a FIFO,
    # which would hold this until a reader came. The hub's logs folder is one
    # no sandboxed agent may write (agents/sandbox.json), which closes the
    # gap between the test and the write.
    if [[ ! -e $file && ! -L $file || -f $file && ! -L $file ]]; then
      printf '%s\n' "$REPLY" >>"$file"
    fi
  } 2>/dev/null
}
