# shellcheck shell=bash
# What every bin/ script may need: the tab server, Node.js and claude, the
# words they say, and what install copies. Sourced through dominus-lib.sh,
# which sets DOMINUS_BACKEND first. Nothing here runs another program as
# it's sourced.

# The tab server's socket ($AH_TABS_SOCKET) can be moved for tests, which
# then never touch the real server. Its name and the folders below come from
# lib/contract.sh, which dominus-lib.sh sources first. $AH_LAYOUT_CACHE is
# where dominus-claude-start saves where node and claude are, which a
# desktop's own PATH usually lacks.
AH_COMPONENT=${0##*/}
AH_COMPONENT=${AH_COMPONENT#dominus-}

# The tab server, where Claude's tabs run. Its config is the Ghostty
# workspace's (ghostty/tmux.conf), linked into ~/.config/ghostty by install:
# a server this starts, with no Ghostty window open yet, still looks as the
# workspace's does.
tab_server() {
  local conf=${XDG_CONFIG_HOME:-$HOME/.config}/ghostty/tmux.conf
  if [[ -f $conf ]]; then
    tmux -L "$AH_TABS_SOCKET" -f "$conf" "$@"
  else
    tmux -L "$AH_TABS_SOCKET" "$@"
  fi
}

# find_node: sets NODE to the Node.js on PATH, else the one
# dominus-claude-start last saw, else fnm's newest. Fails when there's none.
# Each is used only if it fits (lib/node.sh: 26 or later, running
# TypeScript): an upgrade can remove the saved one or replace it in place,
# and a project can pin an older one on PATH. hash and read, not command -v
# and cat in a subshell, and the check memoized, since the tray runs this
# every poll.
find_node() {
  NODE=''
  local on_path='' cached='' n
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
    # None fits: the one on PATH, if any, can still say so.
    [[ -n $NODE ]] || NODE=$on_path
  fi
  [[ -n $NODE ]] && return 0
  ah_log warn "$AH_COMPONENT" "node not found" path "$AH_LAYOUT_CACHE/node" cached "$cached"
  return 1
}

# node_runs_ts <node>: whether that node fits (node_fits in lib/node.sh), kept
# in $AH_LAYOUT_CACHE/node-fits/ until that node changes. A package manager
# installs a binary with its build's time, older than the answer, so the
# answer is kept with the file it was for (inode, size and times, through a
# link) rather than trusted by time.
node_runs_ts() {
  local memo="$AH_LAYOUT_CACHE/node-fits/${1//\//%}" answer=no id saved='' was=''
  id=$(stat -Lc '%i %s %Y %Z' -- "$1" 2>/dev/null) || id=''
  if [[ -f $memo && -n $id ]]; then
    read -r saved was <"$memo"
    if [[ $was == "$id" ]]; then
      [[ $saved == yes ]]
      return
    fi
  fi
  node_fits "$1" && answer=yes
  ah_log info "$AH_COMPONENT" "node checked" path "$1" fits "$answer" major "$DOMINUS_NODE_MAJOR"
  mkdir -p "${memo%/*}" && echo "$answer $id" >"$memo"
  [[ $answer == yes ]]
}

# claude_bin: the claude to run, looked for in the places claudeBin in
# core/paths.ts looks, for when no Node fits to ask it: AGENT_HUB_CLAUDE,
# then the first that runs of PATH's, the one the tab session saved, and the
# installers' places, else a bare claude for PATH to find or fail on.
# tests/contract/paths.test.mjs holds the two to the same answer.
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

# words <path> [name=value …]: a message from core/text.json, its {name}s
# filled; the bare path when Node can't be found to read it.
words() {
  local NODE
  find_node && "$NODE" "$DOMINUS_BACKEND/core/text.ts" "$@" && return
  echo "$1"
}

# copy_prompt_examples [examples] [dest]: each <name>.md.example in prompts/
# copied to <name>.md in ~/.config/dominus/prompts, the file the agents read
# (settings/prompts.ts), where it isn't there yet. A <name>.md an older install
# kept beside the example, which may be a link into the repo, is copied there
# instead, so its edits carry over. It's copied, never moved: an install run
# with another HOME, as the install tests do, must not take your file away.
# Outside the repo, nothing tracks them.
copy_prompt_examples() {
  local src=${1:-$DOMINUS_BACKEND/prompts} dest=${2:-${XDG_CONFIG_HOME:-$HOME/.config}/dominus/prompts} example name old
  mkdir -p "$dest"
  for example in "$src"/*.md.example; do
    [[ -e $example ]] || continue
    name=$(basename "${example%.example}")
    [[ -e $dest/$name ]] && continue
    old=$(readlink -f "$src/$name" 2>/dev/null)
    if [[ -n $old && -f $old ]]; then
      cp "$old" "$dest/$name"
    else
      cp "$example" "$dest/$name"
    fi
  done
}

# copy_env_example [root] [env]: .env.example at the repo root copied to env
# (default .env beside it, or DOMINUS_ENV_FILE), kept to you alone (0600),
# where there's no such file yet. One there already keeps every line you
# wrote, and gets each key the example has that it lacks, empty, at its end.
# Git ignores .env; Tickets reads it (settings/env.ts), from DOMINUS_ENV_FILE
# instead when that's set.
copy_env_example() {
  local root=${1:-$(cd "$DOMINUS_BACKEND/.." && pwd)} key
  local example=$root/.env.example env=${2:-${DOMINUS_ENV_FILE:-$root/.env}}
  [[ -e $example ]] || return 0
  if [[ ! -e $env ]]; then
    (umask 077 && cp "$example" "$env")
    chmod 600 "$env"
    echo "  copied  .env from .env.example: fill in the JIRA_ lines for Tickets"
    return 0
  fi
  while IFS= read -r key; do
    grep -qE "^[[:space:]]*(export[[:space:]]+)?$key=" "$env" && continue
    # A last line with no newline would run into the key.
    if [[ -s $env && -n $(tail -c 1 "$env") ]]; then echo >>"$env"; fi
    printf '%s=\n' "$key" >>"$env"
  done < <(sed -nE 's/^[[:space:]]*([A-Za-z_][A-Za-z0-9_]*)=.*/\1/p' "$example")
  if [[ -n $(find "$env" -perm /077 2>/dev/null) ]]; then
    echo "  warning .env can be read by others: chmod 600 $env" >&2
  fi
}
