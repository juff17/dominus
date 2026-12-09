#!/usr/bin/env bash
set -e

repo=$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)

data="$DEST/.local/share"
mkdir -p "$data"
if [ -e "$data/dominus" ] && [ ! -L "$data/dominus" ]; then
  mkdir -p "$BACKUP_ROOT"
  mv "$data/dominus" "$BACKUP_ROOT/dominus"
  echo "  backup  ~/.local/share/dominus -> ${BACKUP_ROOT/#$HOME/\~}/dominus"
fi
if [ "$(readlink "$data/dominus" 2>/dev/null)" = "$repo" ]; then
  echo "  ok      ~/.local/share/dominus"
else
  ln -sfn "$repo" "$data/dominus"
  echo "  link    ~/.local/share/dominus (this checkout)"
fi

widgets="$DEST/.local/share/plasma/plasmoids"
widget="$widgets/dev.dotfiles.agents"
if [ "${DOMINUS_WIDGET:-on}" != off ]; then
  mkdir -p "$widgets"
  if [ -d "$widget" ] && [ ! -L "$widget" ]; then
    if [ -z "$(find "$widget" ! -type d ! -lname "$repo/*" -print -quit)" ]; then
      rm -r "$widget"
    else
      mkdir -p "$BACKUP_ROOT/plasmoids"
      mv "$widget" "$BACKUP_ROOT/plasmoids/dev.dotfiles.agents"
      echo "  backup  ~/.local/share/plasma/plasmoids/dev.dotfiles.agents -> ${BACKUP_ROOT/#$HOME/\~}/plasmoids/"
    fi
  fi
  ln -sfn "$repo/plasmoid/dev.dotfiles.agents" "$widget"
  echo "  link    ~/.local/share/plasma/plasmoids/dev.dotfiles.agents (the folder)"
  icons="$DEST/.local/share/icons/hicolor/scalable/apps"
  mkdir -p "$icons"
  ln -sfn "$repo/theme/dominus.svg" "$icons/dominus.svg"
  echo "  link    ~/.local/share/icons/hicolor/scalable/apps/dominus.svg"
elif [ -L "$widget" ] && [ "$(readlink "$widget")" = "$repo/plasmoid/dev.dotfiles.agents" ]; then
  rm "$widget"
  echo "  unlink  ~/.local/share/plasma/plasmoids/dev.dotfiles.agents (turned off)"
fi

source "$repo/backend/bin/dominus-lib.sh"

copy_prompt_examples "$repo/backend/prompts" "$PROMPTS_DEST"
echo "  copied  any missing prompts/*.md from their .example to ${PROMPTS_DEST/#$HOME/\~}"
copy_env_example "$repo" "$ENV_DEST"

if [ "$DEST" = "$HOME" ] && pid=$(cat "$AH_DOMINUSD_PID" 2>/dev/null) &&
  tr '\0' ' ' <"/proc/$pid/cmdline" 2>/dev/null | grep -q 'daemon/dominusd\.ts'; then
  kill "$pid" && echo "  stopped dominusd ($pid): the next client starts the new one"
fi
if [ "$DEST" = "$HOME" ]; then rm -f "$AH_API.failed"; fi
