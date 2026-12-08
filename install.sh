#!/usr/bin/env bash
# dominus installer.
#
#   ./install.sh                 asks what to set up (the first time), shows
#                                what it will install, and installs it once you
#                                say yes
#   ./install.sh --reconfigure   asks every page again
#   ./install.sh --yes           says yes to the review for you (no terminal)
#   ./install.sh --links         only the links: no questions, sudo or installers
#   ./install.sh --desktop       only the desktop app (desktop/), and how to
#                                update it: its npm packages when they
#                                changed, a build, that build installed as a
#                                new version in ~/.local/share/dominus-desktop
#                                (old and new version printed), Dominus in the
#                                app menu, and on Ubuntu the AppArmor profile
#                                Electron needs to start (sudo, once)
#
# The walkthrough (install/walkthrough, Node with @inquirer/prompts) first asks
# what to install: the desktop app, and under KDE Plasma 6 the tray widget.
# Then the editor the desktop app opens (with the desktop app only),
# restarting stopped agents, the default folder, and whether the agents the
# hub starts run in Claude Code's sandbox. dominusd, and the skills and hooks
# it needs from Claude Code (the dominus plugin in plugins/dominus/), are
# always installed, with the diagram-pane plugin (plugins/diagram-pane/) for
# the desktop app's Diagrams. Answers go to the hub's Settings and to
# ~/.config/dominus/install.json, so a later run asks nothing. Nothing is
# installed until you approve the review, and your own Claude settings are
# never touched. The Ghostty workspace (ghostty/) isn't installed from here:
# ghostty/README.md says how.
#
# Needs Node.js 26 or later (the hub runs on it), on PATH or from fnm.
#
# ~/.local/share/dominus becomes a link to this checkout. A file already in
# the way is moved into a timestamped backup folder outside this checkout
# (~/.local/state/dominus/backups/<stamp>), so git clean never takes it.
#   DOMINUS_TARGET=/path  with --links: a dry run that writes only under this,
#                         standing in for $HOME: the links, the widget, the
#                         backups, the prompts (.config/dominus/prompts) and the
#                         copy of .env.example (.env)
#   DOMINUS_BACKUP=/path  backup root (default ~/.local/state/dominus/backups)
set -euo pipefail

HERE="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
DEST="${DOMINUS_TARGET:-$HOME}"
# Everything install writes outside the links goes under DEST in a dry run.
# links.sh reads these too.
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
# usable_node, the same pick as the backend's (lib/node.sh).
# shellcheck source=backend/bin/lib/node.sh
source "$HERE/backend/bin/lib/node.sh"
# This repo's plugins and the marketplace they come from (.claude-plugin/ here).
MARKETPLACE=dominus
PLUGIN=dominus@$MARKETPLACE
DIAGRAMS=diagram-pane@$MARKETPLACE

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
apt=() toolkits=() refresh=() claude=0 plugin=0 diagrams=0 widget=off desktop=keep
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
      desktop) desktop=$rest ;;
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

# The installed desktop app: a copy outside this checkout, so editing
# desktop/ or switching branch changes nothing in the app menu until the next
# install or update. Each version gets a folder of its own:
#   versions/<version>-<stamp>/app       desktop/ as npm pack makes it (package.json, dist/)
#   versions/<version>-<stamp>/electron  Electron's binary folder, from desktop/node_modules
#   current                              a link to the version in use
#   dominus-desktop                      what the launcher runs: current's version
# Electron runs the bundle on its own Node, so which Node is active later
# doesn't matter; Node only builds it.
desktop_root() { printf '%s\n' "$DEST/.local/share/dominus-desktop"; }

# installed_desktop_version: the version current names, or nothing.
installed_desktop_version() {
  local pkg
  pkg=$(desktop_root)/current/app/package.json
  if [[ -f $pkg ]]; then "$NODE" -p 'require(process.argv[1]).version' "$pkg"; fi
}

# stage_desktop <dir>: this checkout's build, packed and unpacked into dir/app,
# and Electron's binary folder into dir/electron. The same Electron as the
# version in use is hard-linked from it, so an update with no new Electron
# copies nothing big; a version folder is never written to after this.
stage_desktop() {
  local src=$HERE/desktop out=$1 prev tgz
  # Called from an if, where set -e is off, so each step says it failed.
  mkdir -p "$out/pack" "$out/app" || return 1
  (cd "$src" && PATH="$PATH:$(dirname "$NODE")" npm pack --silent --pack-destination "$out/pack" >/dev/null) || return 1
  tgz=("$out"/pack/*.tgz)
  tar -xzf "${tgz[0]}" -C "$out/app" --strip-components=1 || return 1
  rm -r "$out/pack" || return 1
  prev=$(desktop_root)/current/electron
  if [[ -f $prev/version && $(cat "$prev/version") == "$(cat "$src/node_modules/electron/dist/version" 2>/dev/null)" ]]; then
    cp -al "$(readlink -f "$prev")" "$out/electron"
  else
    cp -a "$src/node_modules/electron/dist" "$out/electron"
  fi
}

# switch_desktop <version folder>: points current at it in one rename, then
# keeps only it and the one it replaced. That one may still be running: an
# open window keeps its own files, since the launcher starts a version by its
# real folder, and the new version runs at the next launch.
switch_desktop() {
  local root versions keep v
  root=$(desktop_root)
  versions=$root/versions
  keep=$(readlink -f "$root/current" 2>/dev/null || true)
  ln -sfn "versions/${1##*/}" "$root/current.new"
  mv -T "$root/current.new" "$root/current"
  for v in "$versions"/*/; do
    v=${v%/}
    [[ $v == "$1" || $v == "$keep" ]] || rm -rf "$v"
  done
}

# The launcher's script: the version current names, by its real folder, with
# the checkout the app starts dominusd from and the .env it reads.
write_desktop_runner() {
  local root
  root=$(desktop_root)
  cat >"$root/dominus-desktop" <<EOF
#!/bin/sh
# Written by dominus's install.sh: starts the installed desktop app.
v=\$(readlink -e "$root/current") || {
  echo "dominus-desktop: nothing installed in $root: run ./install.sh --desktop in $HERE" >&2
  exit 1
}
export DOMINUS_REPO="\${DOMINUS_REPO:-$HERE}" DOMINUS_ENV_FILE="\${DOMINUS_ENV_FILE:-$ENV_DEST}"
exec "\$v/electron/electron" "\$v/app" "\$@"
EOF
  chmod +x "$root/dominus-desktop"
}

# The XDG_DATA_DIRS the app menu (plasmashell) runs with, as systemd started
# it, else this shell's. KDE keeps one launcher cache per value, and a
# terminal's can differ (Nix adds its own), so a rebuild with this shell's
# leaves the app menu's cache, and the Exec it runs, as they were.
session_data_dirs() {
  local dirs
  dirs=$(systemctl --user show-environment 2>/dev/null | sed -n 's/^XDG_DATA_DIRS=//p')
  printf '%s\n' "${dirs:-${XDG_DATA_DIRS-}}"
}

# The desktop app: Electron and the rest from npm into desktop/node_modules, a
# build into desktop/dist, then that build installed as a new version beside
# the one in use, and a launcher in the app menu that runs it. It talks to
# dominusd, which it starts from this checkout when it isn't running. The
# window says it is dominus.desktop (package.json's desktopName, Wayland) and
# dominus-desktop (its X11 class), so a launcher pinned to the taskbar and the
# running window are one entry. With build, its packages are current (the
# walkthrough looked), so only the build runs again. A failed step leaves the
# version in use as it was, and fails.
install_desktop() { # install_desktop <install|build>
  local dir=$HERE/desktop apps=$DEST/.local/share/applications icons=$DEST/.local/share/icons/hicolor/scalable/apps
  local root old new version_dir
  root=$(desktop_root)
  if [[ $1 == install ]]; then
    echo "==> [desktop] npm ci"
    # Any npm will do, so one on PATH goes first, as for diagram-pane.
    (cd "$dir" && PATH="$PATH:$(dirname "$NODE")" npm ci --no-audit --no-fund)
  fi
  echo "==> [desktop] build"
  (cd "$dir" && "$NODE" build.mjs)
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
  old=$(installed_desktop_version)
  new=$("$NODE" -p 'require(process.argv[1]).version' "$dir/package.json")
  echo "==> [desktop] install $new -> $root"
  # Staged in a folder of its own, which current names only once it's whole;
  # one a failed run leaves behind goes when the next run switches.
  mkdir -p "$root/versions"
  version_dir=$(mktemp -d "$root/versions/$new-$(date +%Y%m%d%H%M%S)-XXXX")
  chmod 755 "$version_dir"
  if ! stage_desktop "$version_dir" || ! allow_electron_sandbox "$root/versions/*/electron/electron"; then
    rm -rf "$version_dir"
    echo "Couldn't install the desktop app: the version in use (${old:-none}) is left as it was" >&2
    return 1
  fi
  write_desktop_runner
  switch_desktop "$version_dir"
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
Exec="$root/dominus-desktop"
Icon=dominus
Terminal=false
StartupWMClass=dominus-desktop
Categories=Development;
EOF
  # KDE reads launchers from a cache that can lag behind the file, and its
  # apps keep icons they've drawn: until both refresh, the taskbar and the
  # app menu show the old icon, and the app menu runs the old Exec.
  if command -v kbuildsycoca6 >/dev/null && ! XDG_DATA_DIRS=$(session_data_dirs) kbuildsycoca6 >/dev/null 2>&1; then
    echo "KDE's app cache didn't refresh: run kbuildsycoca6 to see the new icon" >&2
  fi
  if command -v dbus-send >/dev/null && ! dbus-send --session --type=signal /KIconLoader org.kde.KIconLoader.iconChanged int32:0 2>/dev/null; then
    echo "KDE wasn't told the icon changed: log out and in to see it" >&2
  fi
  if [[ -z $old ]]; then
    echo "==> Done: Dominus desktop $new is in the app menu ($apps/dominus.desktop)"
  else
    echo "==> Done: Dominus desktop $old -> $new (an open window runs $old until you start it again)"
  fi
}

# The desktop app not picked: its launcher goes, if it's this install's (or
# one that ran this checkout's desktop/, from before it was installed as a
# copy), and so does the installed copy.
remove_desktop() {
  local launcher=$DEST/.local/share/applications/dominus.desktop root
  root=$(desktop_root)
  if grep -qsF -e "\"$HERE/desktop/" -e "\"$root/" "$launcher"; then
    rm "$launcher"
    echo "  unlink  ~/.local/share/applications/dominus.desktop (the desktop app is turned off)"
  fi
  if [[ -d $root ]]; then
    rm -rf "$root"
    echo "  remove  ~/.local/share/dominus-desktop (the desktop app is turned off)"
  fi
}

# Ubuntu 23.10 and later let a program make user namespaces, which Electron's
# sandbox is built on, only under an AppArmor profile that allows them.
# Without one Electron falls back to chrome-sandbox, which must be setuid
# root, and aborts at start, so the launcher does nothing. This writes the
# allow-all profile Ubuntu ships for VS Code and Obsidian, attached to every
# installed version's Electron by a glob, so an update needs no sudo.
allow_electron_sandbox() { # allow_electron_sandbox <path or glob of the binary>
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
    # npm ci again only when package-lock.json changed since it last ran
    # (npm writes its own copy into node_modules), as the walkthrough does.
    if [[ $HERE/desktop/node_modules/.package-lock.json -nt $HERE/desktop/package-lock.json ]]; then
      install_desktop build
    else
      install_desktop install
    fi
    return
  fi
  plan=$(mktemp "${TMPDIR:-/tmp}/dominus-plan.XXXXXX")
  trap 'rm -f "$plan"' EXIT
  run_walkthrough "$plan"
  read_plan "$plan"
  install_system
  echo "==> [dominus] link -> $DEST"
  DOMINUS_WIDGET=$widget bash "$HERE/install/links.sh"
  install_plugins
  case $desktop in
    install | build) install_desktop "$desktop" ;;
    off) remove_desktop ;;
  esac
  echo "==> Done"
  if [[ $mode == install ]]; then
    echo "    The PR and pipeline features call GitHub and GitLab through gh and glab: log each in to your hosts"
    echo "    (gh auth login, glab auth login --use-keyring). README.md, under Tokens, lists the permissions each needs."
  fi
}

# Sourced (as a test does, to call one function), it only defines them.
if [[ ${BASH_SOURCE[0]} == "$0" ]]; then main "$@"; fi
