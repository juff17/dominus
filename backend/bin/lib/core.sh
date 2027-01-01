# shellcheck shell=bash

AH_COMPONENT=${0##*/}
AH_COMPONENT=${AH_COMPONENT#dominus-}

tab_server() {
  local conf=${XDG_CONFIG_HOME:-$HOME/.config}/ghostty/tmux.conf
  if [[ -f $conf ]]; then
    tmux -L "$AH_TABS_SOCKET" -f "$conf" "$@"
  else
    tmux -L "$AH_TABS_SOCKET" "$@"
  fi
}

find_node() {
  NODE=''
  local on_path='' cached='' n
  if n=$(bundled_node) && node_runs_ts "$n"; then
    NODE=$n
    return 0
  fi
  hash node 2>/dev/null && on_path=${BASH_CMDS[node]}
  { IFS= read -r -d '' cached <"$AH_LAYOUT_CACHE/node"; } 2>/dev/null
  while [[ $cached == *$'\n' ]]; do cached=${cached%$'\n'}; done
  if [[ -n $on_path ]] && node_runs_ts "$on_path"; then
    NODE=$on_path
  elif [[ -x $cached ]] && node_runs_ts "$cached"; then
    NODE=$cached
  else
    while IFS= read -r n; do
      if node_runs_ts "$n"; then
        NODE=$n
        break
      fi
    done < <(fnm_nodes)
    [[ -n $NODE ]] || NODE=$on_path
  fi
  [[ -n $NODE ]] && return 0
  ah_log warn "$AH_COMPONENT" "node not found" path "$AH_LAYOUT_CACHE/node" cached "$cached"
  return 1
}

node_runs_ts() {
  local memo="$AH_LAYOUT_CACHE/node-fits/${1//\//%}" answer=no id saved='' was='' fit=0
  if id=$(stat -Lc '%i %s %Y %Z' -- "$1" 2>/dev/null); then
    id="$DOMINUS_NODE_MIN $id"
  else
    id=''
  fi
  if [[ -f $memo && -n $id ]]; then
    read -r saved was <"$memo"
    if [[ $was == "$id" ]]; then
      [[ $saved == yes ]]
      return
    fi
  fi
  node_fits "$1" || fit=$?
  if ((fit == 2)); then
    ah_log warn "$AH_COMPONENT" "node did not run" path "$1"
    return 1
  fi
  ((fit == 0)) && answer=yes
  ah_log info "$AH_COMPONENT" "node checked" path "$1" fits "$answer" min "$DOMINUS_NODE_MIN"
  mkdir -p "${memo%/*}" && echo "$answer $id" >"$memo"
  [[ $answer == yes ]]
}

claude_bin() {
  if [[ -n ${AGENT_HUB_CLAUDE:-} ]]; then
    printf '%s\n' "$AGENT_HUB_CLAUDE"
    return
  fi
  local saved='' c places=()
  mapfile -t places < <(type -aP claude)
  { IFS= read -r saved <"$AH_CLAUDE"; } 2>/dev/null
  places+=("$saved" "$HOME/.local/bin/claude" "$HOME/.claude/local/claude" /usr/local/bin/claude)
  for c in "${places[@]}"; do
    if [[ -n $c && -x $c && ! -d $c ]]; then
      printf '%s\n' "$c"
      return
    fi
  done
  echo claude
}

words() {
  local NODE
  find_node && "$NODE" "$DOMINUS_BACKEND/core/text.ts" "$@" && return
  echo "$1"
}

drop_blank_prompts() {
  local dest=${1:-${XDG_CONFIG_HOME:-$HOME/.config}/dominus/prompts} name dropped=0
  for name in task todo-handoff ticket review test; do
    if [[ -f $dest/$name.md && ! -L $dest/$name.md && ! -s $dest/$name.md ]]; then
      rm -f "$dest/$name.md"
      dropped=$((dropped + 1))
    fi
  done
  echo "$dropped"
}

copy_env_example() {
  local root=${1:-$(cd "$DOMINUS_BACKEND/.." && pwd)} key
  local example=$root/.env.example env=${2:-${DOMINUS_ENV_FILE:-${XDG_CONFIG_HOME:-$HOME/.config}/dominus/.env}}
  [[ -e $example ]] || return 0
  if [[ ! -e $env ]]; then
    mkdir -p "$(dirname "$env")"
    (umask 077 && cp "$example" "$env")
    chmod 600 "$env"
    echo "  copied  .env from .env.example: set Jira for Tickets in Settings › Jira"
    return 0
  fi
  while IFS= read -r key; do
    grep -qE "^[[:space:]]*(export[[:space:]]+)?$key=" "$env" && continue
    if [[ -s $env && -n $(tail -c 1 "$env") ]]; then echo >>"$env"; fi
    printf '%s=\n' "$key" >>"$env"
  done < <(sed -nE 's/^[[:space:]]*([A-Za-z_][A-Za-z0-9_]*)=.*/\1/p' "$example")
  if [[ -n $(find "$env" -perm /077 2>/dev/null) ]]; then
    echo "  warning .env can be read by others: chmod 600 $env" >&2
  fi
}
