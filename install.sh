#!/usr/bin/env bash
# dominus installer.
#
#   ./install.sh                 asks what to set up (the first time), shows
#                                what it will install, and installs it once you
#                                say yes
#   ./install.sh --reconfigure   asks every page again
#   ./install.sh --yes           says yes to the review for you (no terminal)
#   ./install.sh --links         only the links: no questions, sudo or installers
#   ./install.sh --desktop       only the desktop app (desktop/): its npm
#                                packages, a build, Dominus in the app menu,
#                                and on Ubuntu the AppArmor profile Electron
#                                needs to start (sudo, once)
#
# The walkthrough (install/walkthrough, Node with @inquirer/prompts) has five
# pages: the optional parts (the btop header, the KDE widget),
# the editor the desktop app opens, restarting stopped agents, the default folder, and
# whether the agents the hub starts run in Claude Code's sandbox.
# Agent Hub itself, and the skills and hooks it needs from Claude Code (the
# dominus plugin in plugins/dominus/), are always installed, with the diagram-pane
# plugin (plugins/diagram-pane/) for the desktop app's Diagrams. Answers go to the
# hub's Settings and to ~/.config/dominus/install.json, so a later run asks
# nothing. Nothing is installed until you approve the review, and your own
# Claude settings are never touched.
#
# Needs Node.js 26 or later (the hub runs on it), on PATH or from fnm.
#
# Linking is per file, so ~/.config/ghostty can hold files of your own. A file
# already in the way is moved into a timestamped backup folder outside this
# checkout (~/.local/state/dominus/backups/<stamp>), keeping its relative path,
# so git clean never takes it. A link into this repo, or one left from the dotfiles repo's
# layout (…/modules/ghostty/home/.config/ghostty/…), is replaced without a
# backup. In ~/.config/ghostty and the folders below it, a link into this repo
# whose file is gone (moved or deleted here) is removed, and so is any link
# still into the dotfiles layout once this repo has no such file. The tests
# (*.test.ts) aren't linked, since nothing runs them from there.
#   DOMINUS_TARGET=/path  with --links: a dry run that writes only under this,
#                         standing in for $HOME: the links, the widget, the
#                         backups, the prompts (.config/dominus/prompts) and the
#                         copy of .env.example (.env)
#   DOMINUS_BACKUP=/path  backup root (default ~/.local/state/dominus/backups)
set -euo pipefail

HERE="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
DEST="${DOMINUS_TARGET:-$HOME}"
# Everything install writes outside the links goes under DEST in a dry run.
# after-link.sh reads these too.
if [[ -n ${DOMINUS_TARGET:-} ]]; then
  STATE_HOME=$DEST/.local/state
  PROMPTS_DEST=$DEST/.config/dominus/prompts
  ENV_DEST=${DOMINUS_ENV_FILE:-$DEST/.env}
else
  STATE_HOME=${XDG_STATE_HOME:-$HOME/.local/state}
  PROMPTS_DEST=${XDG_CONFIG_HOME:-$HOME/.config}/dominus/prompts
  ENV_DEST=${DOMINUS_ENV_FILE:-$HERE/.env}
fi
BACKUP_ROOT="${DOMINUS_BACKUP:-$STATE_HOME/dominus/backups}/$(date +%Y%m%d%H%M%S)"
export DEST BACKUP_ROOT PROMPTS_DEST ENV_DEST
CONFIG="$HERE/ghostty"
# usable_node, the same pick as the backend's (lib/node.sh).
# shellcheck source=backend/bin/lib/node.sh
source "$HERE/backend/bin/lib/node.sh"
CONFIG_DEST="$DEST/.config/ghostty"
# Where the dotfiles repo kept this config, to recognise links left from it.
LEGACY='*/modules/ghostty/home/.config/ghostty/*'
# Files in ghostty/ only the tests use, never linked.
DEV_ONLY='*.test.ts'
# This repo's plugins and the marketplace they come from (.claude-plugin/ here).
MARKETPLACE=dominus
PLUGIN=dominus@$MARKETPLACE
DIAGRAMS=diagram-pane@$MARKETPLACE

place() { # place <src-file> <path under ~/.config/ghostty>
  local src="$1" rel="$2" dest="$CONFIG_DEST/$2" target=''
  if [ -L "$dest" ] && [ "$(readlink -f "$dest")" = "$(readlink -f "$src")" ]; then
    echo "  ok      ~/.config/ghostty/$rel"
    return
  fi
  if [ -L "$dest" ]; then target=$(readlink "$dest"); fi
  # shellcheck disable=SC2053 # $LEGACY is a pattern
  if [[ -n $target && ($target == "$HERE"/* || $target == $LEGACY) ]]; then
    rm "$dest"
  elif [ -e "$dest" ] || [ -L "$dest" ]; then
    mkdir -p "$(dirname "$BACKUP_ROOT/$rel")"
    mv "$dest" "$BACKUP_ROOT/$rel"
    echo "  backup  ~/.config/ghostty/$rel -> ${BACKUP_ROOT/#$HOME/\~}/$rel"
  fi
  mkdir -p "$(dirname "$dest")"
  ln -s "$src" "$dest"
  echo "  link    ~/.config/ghostty/$rel"
}

# ~/.config/ghostty as one link, as the dotfiles repo once made it, would have
# place write through it into wherever it leads, this repo included. A link
# into this repo or into the dotfiles layout gives way to a real folder; a
# link anywhere else is yours, so the install stops rather than write there.
own_config_dest() {
  local target resolved here
  [ -L "$CONFIG_DEST" ] || return 0
  target=$(readlink "$CONFIG_DEST")
  # A relative link names a path from the link's own folder, and a link can
  # reach this repo by another path (a linked parent folder), so the link and
  # the repo are compared fully resolved. A link to a folder that's gone
  # resolves to nothing, and is judged by what it names.
  resolved=$(readlink -f "$CONFIG_DEST") || resolved=''
  here=$(readlink -f "$HERE")
  [[ $target == /* ]] || target="$(dirname "$CONFIG_DEST")/$target"
  # shellcheck disable=SC2053 # $LEGACY is a pattern
  if [[ (-n $resolved && $resolved == "$here"/*) || $target == "$CONFIG" || $target == "$HERE"/* || $target/ == $LEGACY ]]; then
    rm "$CONFIG_DEST"
    echo "  unlink  ~/.config/ghostty (a link to the whole folder; its files are linked one by one now)"
    return 0
  fi
  echo "$CONFIG_DEST is a link to $target, so its files would be linked in there: make it a folder (or move it aside), then run this again" >&2
  return 1
}

# A folder inside ~/.config/ghostty can be a link too (GNU stow folds one
# so), and place would write through it just the same. Only a link standing
# where this repo has a folder matters: one into this repo or the dotfiles
# layout gives way to a real folder, one anywhere else stops the install.
unfold_dirs() {
  local link rel target resolved here
  [ -d "$CONFIG_DEST" ] || return 0
  here=$(readlink -f "$HERE")
  while IFS= read -r -d '' link; do
    rel=${link#"$CONFIG_DEST"/}
    [ -d "$CONFIG/$rel" ] || continue
    target=$(readlink "$link")
    resolved=$(readlink -f "$link") || resolved=''
    [[ $target == /* ]] || target="$(dirname "$link")/$target"
    # shellcheck disable=SC2053 # $LEGACY is a pattern
    if [[ (-n $resolved && $resolved == "$here"/*) || $target == "$HERE"/* || $target/ == $LEGACY ]]; then
      rm "$link"
      echo "  unlink  ~/.config/ghostty/$rel (a link to a folder; its files are linked one by one now)"
    else
      echo "$link is a link to $target, so its files would be linked in there: make it a folder (or move it aside), then run this again" >&2
      return 1
    fi
  done < <(find "$CONFIG_DEST" -type l -print0)
}

prune() {
  local link target
  [ -d "$CONFIG_DEST" ] || return 0
  while IFS= read -r -d '' link; do
    target=$(readlink "$link")
    # shellcheck disable=SC2053 # $LEGACY is a pattern
    if [[ ($target == "$HERE"/* && (! -e $link || $target == $DEV_ONLY)) || $target == $LEGACY ]]; then
      rm "$link"
      echo "  unlink  ~/${link#"$DEST"/}"
    fi
  done < <(find "$CONFIG_DEST" -type l -print0)
}

link_ghostty() { # link_ghostty <on|off: the KDE widget>
  local f
  own_config_dest
  unfold_dirs
  # A .example is copied by after-link.sh, not linked. Tests and the README
  # aren't needed at run time, and a link made to one before is pruned.
  while IFS= read -r -d '' f; do
    place "$f" "${f#"$CONFIG"/}"
  done < <(find "$CONFIG" -type f ! -name '.gitkeep' ! -name '*.example' ! -name 'README.md' ! -name "$DEV_ONLY" -print0)
  prune
  DOMINUS_WIDGET=$1 bash "$HERE/install/after-link.sh"
}

# The walkthrough's one package, installed into this checkout's node_modules
# (gitignored) the first time. The dev tools come too: npm ci replaces
# node_modules whole, and leaving them out would take the type checker from a
# checkout you also work in.
ensure_prompts() {
  [ -d "$HERE/node_modules/@inquirer/prompts" ] && return 0
  echo "==> Installing the walkthrough's prompts (npm ci)"
  # Any npm will do, so one on PATH goes first, as for diagram-pane.
  (cd "$HERE" && PATH="$PATH:$(dirname "$NODE")" npm ci --no-audit --no-fund >/dev/null)
}

claude_cmd() { command -v claude || echo "$HOME/.local/bin/claude"; }

# marketplace_dir <name>: prints where Claude Code reads that marketplace from
# (a folder's path, else its source), and fails when it has none of that name.
marketplace_dir() {
  "$(claude_cmd)" plugin marketplace list --json 2>/dev/null | "$NODE" -e '
    const list = JSON.parse(require("fs").readFileSync(0, "utf8"))
    const m = Array.isArray(list) && list.find(m => m?.name === process.argv[1])
    if (!m) process.exit(1)
    const source = typeof m.source === "object" ? (m.source?.path ?? m.source?.repo) : m.source
    console.log(m.installLocation ?? m.path ?? source ?? "")' "$1"
}

# Adds this checkout as the plugins' marketplace when it isn't one yet, else
# re-reads it so a plugin added to it since is found. One added from another
# checkout keeps serving the plugins from there, which is said: taking it away
# would uninstall them, so that's left to you.
ensure_marketplace() {
  local claude where
  claude=$(claude_cmd)
  if ! where=$(marketplace_dir "$MARKETPLACE"); then
    "$claude" plugin marketplace add "$HERE"
    return
  fi
  if [[ -n $where && $(readlink -f "$where") != "$(readlink -f "$HERE")" ]]; then
    echo "    warning: Claude Code's $MARKETPLACE marketplace is $where, not this checkout, so its plugins come from there." >&2
    echo "    To use this checkout: claude plugin marketplace remove $MARKETPLACE, then run ./install.sh again." >&2
  fi
  "$claude" plugin marketplace update "$MARKETPLACE"
}

# Claude Code installs a copy of each plugin's folder here.
install_plugin() { # install_plugin <plugin@marketplace>
  echo "==> Claude Code plugin $1"
  "$(claude_cmd)" plugin install "$1" --scope user
}

# An installed plugin is that copy, made when it was installed, so skills and
# hooks added here since (ticket-work, ticket-guard) reach it only through an
# update. A failed update is said, not fatal: the old copy still works.
refresh_plugin() { # refresh_plugin <plugin@marketplace>
  echo "==> Claude Code plugin $1 (update)"
  "$(claude_cmd)" plugin update "$1" --scope user || echo "    couldn't update $1: run claude plugin update $1 --scope user" >&2
}

# Anthropic's plugins the review and test skills call (plan.ts TOOLKITS), from
# its official marketplace, added first if this Claude Code doesn't have it.
# A failed one is said, not fatal: the skill asks for it when it runs.
official=0
install_toolkit() { # install_toolkit <plugin@claude-plugins-official>
  local claude
  claude=$(claude_cmd)
  echo "==> Claude Code plugin $1"
  if ((!official)) && ! marketplace_dir claude-plugins-official >/dev/null; then
    "$claude" plugin marketplace add anthropics/claude-plugins-official || true
  fi
  official=1
  "$claude" plugin install "$1" --scope user || echo "    couldn't install $1: run claude plugin install $1 --scope user" >&2
}

# diagram-pane renders with mermaid-cli, from npm; it uses the system Chrome,
# so puppeteer's own copy isn't downloaded. Any npm will do, so one on PATH
# goes first and the Node found above is only the fallback. The plugin is
# installed only if it isn't yet: one installed already is in refresh.
install_diagrams() {
  echo "==> diagram-pane's npm packages (npm ci)"
  (cd "$HERE/plugins/diagram-pane" && PATH="$PATH:$(dirname "$NODE")" PUPPETEER_SKIP_DOWNLOAD=1 npm ci --omit=dev --no-audit --no-fund >/dev/null)
  [[ " ${refresh[*]} " == *" $DIAGRAMS "* ]] || install_plugin "$DIAGRAMS"
}

# parse_args <arg>...: sets mode (install or links) and the walkthrough's flags.
mode=install
flags=()
parse_args() {
  local a
  for a in "$@"; do
    case "$a" in
      --links) mode=links flags+=(--links) ;;
      --desktop) mode=desktop ;;
      --reconfigure | --yes) flags+=("$a") ;;
      -h | --help)
        # The whole comment header, up to the first line of code.
        sed -n '2,/^[^#]/{/^#/s/^# \{0,1\}//p}' "$0"
        exit 0
        ;;
      *)
        echo "unknown argument: $a (--reconfigure, --yes, --links, --desktop)" >&2
        exit 1
        ;;
    esac
  done
  if [[ -n ${DOMINUS_TARGET:-} && $mode != links ]]; then
    echo "DOMINUS_TARGET only goes with --links: it moves where the links go, not what gets installed" >&2
    exit 1
  fi
}

# run_walkthrough <plan file>: asks, reviews, and writes the approved plan.
# Exits here when nothing was approved.
run_walkthrough() {
  local status=0
  # Only a walkthrough at a terminal asks anything, so only it needs the
  # prompts: --links, --yes from a script and a run with no terminal work on
  # a fresh clone with no network.
  if [[ $mode != links && -t 0 && -t 1 ]]; then ensure_prompts; fi
  "$NODE" "$HERE/install/walkthrough/main.ts" --plan "$1" "${flags[@]}" || status=$?
  case $status in
    0) ;;
    10) exit 0 ;;
    *) exit "$status" ;;
  esac
}

# read_plan <plan file>: the steps plan.ts's planFile wrote, into the
# variables below.
apt=() toolkits=() refresh=() claude=0 plugin=0 diagrams=0 widget=off
read_plan() {
  local step rest
  while read -r step rest; do
    case $step in
      apt) read -ra apt <<<"$rest" ;;
      claude) claude=1 ;;
      plugin) plugin=1 ;;
      refresh) refresh+=("$rest") ;;
      toolkit) toolkits+=("$rest") ;;
      diagrams) diagrams=1 ;;
      widget) widget=$rest ;;
    esac
  done <"$1"
}

# The system's own packages and Claude Code, with one password asked before
# the first step that needs it.
install_system() {
  if ((${#apt[@]})); then sudo -v; fi
  if ((${#apt[@]})); then
    echo "==> apt: ${apt[*]}"
    # Lists older than the archive name versions it has since dropped, and
    # the install would fail on them. A broken source of your own (an
    # expired key, a PPA gone) fails the update but not the install.
    sudo apt-get update || echo "apt-get update failed (a broken source?): installing from the lists apt has" >&2
    sudo apt-get install -y "${apt[@]}"
  fi
  if ((claude)); then
    echo "==> Claude Code"
    curl -fsSL https://claude.ai/install.sh | bash
  fi
}

# This repo's plugins, installed or updated, then Anthropic's.
install_plugins() {
  local id t
  if ((plugin || diagrams || ${#refresh[@]})); then ensure_marketplace; fi
  if ((plugin)); then install_plugin "$PLUGIN"; fi
  if ((diagrams)); then install_diagrams; fi
  for id in "${refresh[@]}"; do refresh_plugin "$id"; done
  for t in "${toolkits[@]}"; do install_toolkit "$t"; done
}

# The desktop app: Electron and the rest from npm into desktop/node_modules,
# a build into desktop/dist, and a launcher in the app menu that runs it from
# this checkout. It talks to dominusd, which it starts when it isn't running.
# The window says it is dominus.desktop (package.json's desktopName, Wayland)
# and dominus-desktop (its X11 class), so a launcher pinned to the taskbar
# and the running window are one entry.
install_desktop() {
  local dir=$HERE/desktop apps=$DEST/.local/share/applications icons=$DEST/.local/share/icons/hicolor/scalable/apps
  echo "==> [desktop] npm ci, build"
  (cd "$dir" && "$(dirname "$NODE")/npm" ci && "$NODE" build.mjs)
  # Electron's own install script downloads its binary; npm set to skip
  # scripts leaves the package without it, and the launcher would do nothing.
  if [[ ! -x $dir/node_modules/electron/dist/electron ]]; then
    echo "==> [desktop] fetching Electron's binary"
    (cd "$dir" && "$NODE" node_modules/electron/install.js)
  fi
  if [[ ! -x $dir/node_modules/electron/dist/electron ]]; then
    echo "Electron's binary isn't in $dir/node_modules/electron/dist: run node node_modules/electron/install.js there and look at what it says" >&2
    return 1
  fi
  allow_electron_sandbox "$dir/node_modules/electron/dist/electron" || return 1
  # The icon goes in the icon theme, named, because the taskbar looks a
  # window's icon up by name and doesn't always take a file path. A link, so
  # a new icon from theme/build.mjs needs no install.
  mkdir -p "$apps" "$icons"
  ln -sfn "$HERE/theme/dominus.svg" "$icons/dominus.svg"
  cat >"$apps/dominus.desktop" <<EOF
[Desktop Entry]
Type=Application
Name=Dominus
Comment=Your Claude agents, monitors and approvals
Exec="$dir/node_modules/electron/dist/electron" "$dir"
Icon=dominus
Terminal=false
StartupWMClass=dominus-desktop
Categories=Development;
EOF
  # KDE reads launchers from a cache that can lag behind the file, and its
  # apps keep icons they've drawn: until both refresh, the taskbar and the
  # app menu show the old icon.
  if command -v kbuildsycoca6 >/dev/null && ! kbuildsycoca6 >/dev/null 2>&1; then
    echo "KDE's app cache didn't refresh: run kbuildsycoca6 to see the new icon" >&2
  fi
  if command -v dbus-send >/dev/null && ! dbus-send --session --type=signal /KIconLoader org.kde.KIconLoader.iconChanged int32:0 2>/dev/null; then
    echo "KDE wasn't told the icon changed: log out and in to see it" >&2
  fi
  echo "==> Done: Dominus is in the app menu ($apps/dominus.desktop)"
}

# Ubuntu 23.10 and later let a program make user namespaces, which Electron's
# sandbox is built on, only under an AppArmor profile that allows them.
# Without one Electron falls back to chrome-sandbox, which must be setuid
# root, and aborts at start, so the launcher does nothing. This writes the
# allow-all profile Ubuntu ships for VS Code and Obsidian, for this checkout's
# Electron; npm ci puts the binary back at the same path, so it lasts.
allow_electron_sandbox() {
  local bin=$1 profile=/etc/apparmor.d/dominus
  [[ $(cat /proc/sys/kernel/apparmor_restrict_unprivileged_userns 2>/dev/null) == 1 ]] || return 0
  if grep -qsF "\"$bin\"" "$profile"; then return 0; fi
  echo "==> [desktop] AppArmor profile so Electron can sandbox itself: $profile (sudo)"
  if ! sudo tee "$profile" >/dev/null <<EOF || ! sudo apparmor_parser -r "$profile"; then
# Written by dominus's install.sh --desktop. Like Ubuntu's profile for VS
# Code, it allows everything and only lets Electron make the user namespaces
# its sandbox needs.

abi <abi/4.0>,
include <tunables/global>

profile dominus "$bin" flags=(unconfined) {
  userns,

  include if exists <local/dominus>
}
EOF
    echo "Electron can't start without that profile: run ./install.sh --desktop again where sudo works" >&2
    return 1
  fi
}

main() {
  parse_args "$@"
  if ! NODE=$(usable_node); then
    echo "install.sh needs Node.js $DOMINUS_NODE_MAJOR or later (the hub runs on it): install one, for example with fnm, then run this again" >&2
    exit 1
  fi
  if [[ $mode == desktop ]]; then
    install_desktop
    return
  fi
  plan=$(mktemp "${TMPDIR:-/tmp}/dominus-plan.XXXXXX")
  trap 'rm -f "$plan"' EXIT
  run_walkthrough "$plan"
  read_plan "$plan"
  install_system
  echo "==> [dominus] link -> $DEST"
  link_ghostty "$widget"
  install_plugins
  echo "==> Done"
  if [[ $mode == install ]]; then
    echo "    The PR and pipeline features call GitHub and GitLab through gh and glab: log each in to your hosts"
    echo "    (gh auth login, glab auth login --use-keyring). README.md, under Tokens, lists the permissions each needs."
  fi
}

# Sourced (as a test does, to call one function), it only defines them.
if [[ ${BASH_SOURCE[0]} == "$0" ]]; then main "$@"; fi
