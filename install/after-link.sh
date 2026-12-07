#!/usr/bin/env bash
# Runs after ghostty/ is linked. install.sh sets DEST, BACKUP_ROOT,
# PROMPTS_DEST and ENV_DEST, which all lie under DOMINUS_TARGET in a dry run,
# so this writes nowhere else. The layout builds its tmux layout in any window
# it hasn't seen, so the windows already open are recorded as known (not for a
# dry-run target).
set -e

repo=$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)

# ~/.local/share/dominus is this checkout, as one link: the plugin's hooks
# and MCP server, its skills and the Agents widget run the backend's scripts
# through it (~/.local/share/dominus/backend/bin/…), and find the install's
# .env beside it. Anything else there goes to the backups.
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

# The Agents panel widget is linked as one folder, not file by file like
# ghostty/: Plasma refuses a widget whose files are links that lead outside
# its folder ("path traversal"), and then says the package doesn't exist.
# DOMINUS_WIDGET=off (the walkthrough's answer, or no Plasma 6) leaves it
# out, and takes away the link to it made before.
widgets="$DEST/.local/share/plasma/plasmoids"
widget="$widgets/dev.dotfiles.agents"
if [ "${DOMINUS_WIDGET:-on}" != off ]; then
  mkdir -p "$widgets"
  if [ -d "$widget" ] && [ ! -L "$widget" ]; then
    # A folder of per-file links into this repo, from before, is replaced.
    # Anything else goes to the backups, not beside it, where Plasma would
    # find a second widget with the same Id.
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
  # Its icon in Add Widgets, the Dominus gear, comes from the icon theme.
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

# A dominusd already running keeps serving the code it started with: it is
# stopped, and the next client to ask (the tray, the app) starts the new
# one. Only while that pid is still a dominusd, and never in a dry run.
if [ "$DEST" = "$HOME" ] && pid=$(cat "$AH_DOMINUSD_PID" 2>/dev/null) &&
  tr '\0' ' ' <"/proc/$pid/cmdline" 2>/dev/null | grep -q 'daemon/dominusd\.ts'; then
  kill "$pid" && echo "  stopped dominusd ($pid): the next client starts the new one"
fi
# The record of starts that failed (core/api.ts's backoff) was for the old
# code: the new one is tried at once rather than up to a minute later.
[ "$DEST" = "$HOME" ] && rm -f "$AH_API.failed"

[ "$DEST" = "$HOME" ] && pgrep -x ghostty >/dev/null || exit 0

# The Ghostty workspace's own window records (ghostty/bin/lib/workspace.sh).
source "$repo/ghostty/bin/lib/workspace.sh"

if state=$(state_dir); then
  windows >>"$state/known"
  echo "  marked open Ghostty windows as existing"
fi
