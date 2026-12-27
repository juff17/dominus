#!/usr/bin/env bash
input=$(cat)

settings=${AGENT_HUB_SETTINGS:-${XDG_STATE_HOME:-$HOME/.local/state}/agent-hub/settings.json}
on=$(jq -r 'if has("worktree.fetch") then ."worktree.fetch" != false else true end' "$settings" 2>/dev/null)
[[ $on == false ]] && exit 0

tool=$(jq -r '.tool_name // ""' <<<"$input")
cwd=$(jq -r '.cwd // ""' <<<"$input")
case $tool in
  EnterWorktree) [[ $(jq -r '.tool_input.path // ""' <<<"$input") ]] && exit 0 ;;
  Bash) jq -r '.tool_input.command // ""' <<<"$input" | grep -qE '\bgit\b[^;&|]*\bworktree[[:space:]]+add\b' || exit 0 ;;
  *) exit 0 ;;
esac

[[ -d $cwd ]] && cd "$cwd" 2>/dev/null || exit 0
git rev-parse --git-dir >/dev/null 2>&1 || exit 0

remotes=$(git remote)
if grep -qxF origin <<<"$remotes"; then
  remote=origin
elif [[ $(wc -l <<<"$remotes") -eq 1 && -n $remotes ]]; then
  remote=$remotes
else
  exit 0
fi

users() { git -C / config "$@" 2>/dev/null; }
plain_ssh='^ssh( (-[46]|-p [0-9]+|-i [A-Za-z0-9_./~+@-]+|-o IdentitiesOnly=(yes|no)))*$'
ssh=$(git config core.sshCommand)
[[ $ssh =~ $plain_ssh ]] || ssh=$(users core.sshCommand)

safe=(-c core.fsmonitor= -c core.hooksPath=/dev/null -c protocol.ext.allow=never -c protocol.git.allow=never -c core.askPass="$(users core.askPass)" -c credential.helper=)
while IFS= read -r helper; do safe+=(-c credential.helper="$helper"); done < <(users --get-all credential.helper)
if ! err=$(GIT_SSH_COMMAND=${GIT_SSH_COMMAND:-${ssh:-ssh}} GIT_TERMINAL_PROMPT=0 timeout 30 git "${safe[@]}" fetch --quiet --upload-pack=git-upload-pack "$remote" </dev/null 2>&1); then
  msg="git fetch $remote failed before making the worktree, so it starts from the last fetch: ${err:-timed out}"
  jq -n --arg m "$msg" '{systemMessage: $m}'
fi
exit 0
