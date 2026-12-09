# shellcheck shell=bash

AH_LOG_MAX_BYTES=$((1024 * 1024))
# shellcheck source=contract.sh
[[ -n ${AH_LOGS:-} ]] || source "${BASH_SOURCE[0]%/*}/contract.sh"

ah_log_dir() {
  REPLY=$AH_LOGS
}

ah_log_level_ok() {
  local -A rank=([debug]=10 [info]=20 [warn]=30 [error]=40)
  local bar=''
  [[ -n ${AGENT_HUB_LOG_LEVEL:-} ]] && bar=${rank[$AGENT_HUB_LOG_LEVEL]:-}
  [[ -n $bar ]] || { [[ ${AGENT_HUB_DEBUG:-} == 1 ]] && bar=10 || bar=20; }
  ((${rank[$1]:-0} >= bar))
}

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

ah_log_line() {
  local level=$1 component=$2 message=$3
  shift 3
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
  ah_log_append "$dir" "$2" ||
    { [[ -n ${AGENT_HUB_SANDBOX_LOG_DIR:-} ]] && ah_log_append "$AGENT_HUB_SANDBOX_LOG_DIR" "$2"; } ||
    true
}

ah_log_append() {
  local dir=$1 file=$1/$2.log
  {
    [[ -d $dir ]] || mkdir -p "$dir" || return 1
    if ((RANDOM % 64 == 0)) && [[ -f $file ]]; then
      local size
      size=$(stat -c %s "$file" 2>/dev/null) || size=0
      ((size > AH_LOG_MAX_BYTES)) && mv -f "$file" "$file.1"
    fi
    if [[ ! -e $file && ! -L $file || -f $file && ! -L $file ]]; then
      printf '%s\n' "$REPLY" >>"$file"
    fi
  } 2>/dev/null
}
