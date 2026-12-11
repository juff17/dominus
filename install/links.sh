#!/usr/bin/env bash
set -e

repo=$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)

data="$DEST/.local/share"
root="$data/dominus"
mkdir -p "$data"
if [ -L "$root" ]; then
  was=$(readlink "$root")
  rm "$root"
  echo "  unlink  ~/.local/share/dominus (it linked to $was; it's a folder of versions now)"
elif [ -e "$root" ] && [ ! -d "$root/versions" ]; then
  mkdir -p "$BACKUP_ROOT"
  mv "$root" "$BACKUP_ROOT/dominus"
  echo "  backup  ~/.local/share/dominus -> ${BACKUP_ROOT/#$HOME/\~}/dominus"
fi
mkdir -p "$root/versions"

if [ -e "$repo/.git" ]; then
  name=dev
  if [ "$(readlink "$root/versions/dev" 2>/dev/null)" = "$repo" ]; then
    echo "  ok      ~/.local/share/dominus/versions/dev"
  else
    ln -sfn "$repo" "$root/versions/dev"
    echo "  link    ~/.local/share/dominus/versions/dev (this checkout)"
  fi
else
  name=$(basename "$repo")
fi
if [ "$(readlink "$root/current" 2>/dev/null)" = "versions/$name" ]; then
  echo "  ok      ~/.local/share/dominus/current -> versions/$name"
else
  ln -sfn "versions/$name" "$root/current.new"
  mv -T "$root/current.new" "$root/current"
  echo "  link    ~/.local/share/dominus/current -> versions/$name"
fi
ln -sfn current/backend "$root/backend"
mkdir -p "$DEST/.local/bin"
ln -sfn "$root/current/backend/bin/dominus" "$DEST/.local/bin/dominus"
echo "  link    ~/.local/bin/dominus"

widget="$DEST/.local/share/plasma/plasmoids/dev.dotfiles.agents"
if [ -L "$widget" ] && [ "$(readlink "$widget")" = "$repo/plasmoid/dev.dotfiles.agents" ]; then
  rm "$widget"
  echo "  unlink  ~/.local/share/plasma/plasmoids/dev.dotfiles.agents (the KDE widget is gone)"
fi

source "$repo/backend/bin/dominus-lib.sh"

dropped=$(drop_blank_prompts "$PROMPTS_DEST")
if [ "$dropped" != 0 ]; then echo "  removed $dropped blank prompts/*.md from ${PROMPTS_DEST/#$HOME/\~}: Settings edits your instructions"; fi
copy_env_example "$repo" "$ENV_DEST"

if [ "$DEST" = "$HOME" ] && pid=$(cat "$AH_DOMINUSD_PID" 2>/dev/null) &&
  tr '\0' ' ' <"/proc/$pid/cmdline" 2>/dev/null | grep -q 'daemon/dominusd\.ts'; then
  kill "$pid" && echo "  stopped dominusd ($pid): the next client starts the new one"
fi
if [ "$DEST" = "$HOME" ]; then rm -f "$AH_API.failed"; fi
