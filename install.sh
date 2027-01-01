#!/usr/bin/env bash
set -euo pipefail

HERE="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd -P)"

if [[ -e $HERE/.git ]]; then KIND=dev; else KIND=release; fi
DEST="${DOMINUS_TARGET:-$HOME}"
if [[ -n ${DOMINUS_TARGET:-} ]]; then
  STATE_HOME=$DEST/.local/state
  PROMPTS_DEST=$DEST/.config/dominus/prompts
  ENV_DEST=${DOMINUS_ENV_FILE:-$DEST/.config/dominus/.env}
else
  STATE_HOME=${XDG_STATE_HOME:-$HOME/.local/state}
  PROMPTS_DEST=${XDG_CONFIG_HOME:-$HOME/.config}/dominus/prompts
  ENV_DEST=${DOMINUS_ENV_FILE:-${XDG_CONFIG_HOME:-$HOME/.config}/dominus/.env}
fi
BACKUP_ROOT="${DOMINUS_BACKUP:-$STATE_HOME/dominus/backups}/$(date +%Y%m%d%H%M%S)"
export DEST BACKUP_ROOT PROMPTS_DEST ENV_DEST
# shellcheck source=backend/bin/lib/node.sh
source "$HERE/backend/bin/lib/node.sh"
MARKETPLACE=dominus
MARKET_DIR=$HOME/.local/share/dominus/current
PLUGIN=dominus@$MARKETPLACE
DIAGRAMS=diagram-pane@$MARKETPLACE

replace_packages() {
  echo "==> Installing the backend's packages again: they are out of date, or an install was cut off"
  "$NODE" --input-type=module -e '
    const [checkout] = process.argv.slice(1)
    const { packagesCurrent, stagePackages, swapPackages } = await import(`${checkout}/backend/release/packages.ts`)
    const say = line => console.error(line)
    swapPackages(stagePackages(checkout, say, { onlyNeeded: true }), say)
    process.exitCode = packagesCurrent(checkout) ? 0 : 1
  ' "$HERE"
}

ensure_packages() {
  local there='' lock=$HERE/package-lock.json mark=$HERE/node_modules/.package-lock.json
  [ -d "$HERE/node_modules/@inquirer/prompts" ] && [ -d "$HERE/node_modules/sherpa-onnx-node" ] && [ -d "$HERE/node_modules/zod" ] && there=1
  if [[ $KIND == release ]]; then
    [[ -z $there ]] || return 0
    echo "This release is missing packages in $HERE/node_modules: run the one-line installer again" >&2
    exit 1
  fi
  if [[ -n $there && (! -e $lock || (-e $mark && ! $lock -nt $mark)) ]]; then return 0; fi
  if [[ -n $there ]]; then
    replace_packages
    return
  fi
  echo "==> Installing the backend's packages (npm ci)"
  (cd "$HERE" && PATH="$PATH:$(dirname "$NODE")" npm ci --no-audit --no-fund >/dev/null)
}

data_layout() {
  local n
  n=$(sed -n 's/.*"layout": *\([0-9][0-9]*\).*/\1/p' "$1/backend/services/data/layout.json" 2>/dev/null) || true
  echo "${n:-0}"
}

keep_data_readable() {
  local root=$DEST/.local/share/dominus name now
  name=$(basename "$HERE")
  [[ $DEST == "$HOME" ]] && now=$(readlink -e "$root/current") && [[ $now != "$HERE" ]] || return 0
  (($(data_layout "$now") > $(data_layout "$HERE"))) || return 0
  if [[ $KIND == dev ]]; then
    echo "This checkout is too old to read the data of the version in use ($now), so nothing was switched. Run git pull here, then this again" >&2
    exit 1
  fi
  echo "==> Dominus $name can't read your data as it is now, so the version in use writes it back first, then switches"
  DOMINUS_HOME=$root "$now/backend/bin/dominus" use "$name" || true
  if [[ $(readlink "$root/current") != "versions/$name" ]]; then
    echo "Your data wasn't written back for Dominus $name, so nothing was switched. Fix what it says above, then run dominus use $name" >&2
    exit 1
  fi
}

claude_cmd() { command -v claude || echo "$HOME/.local/bin/claude"; }
agy_cmd() { command -v agy || echo "$HOME/.local/bin/agy"; }

path_hint() {
  [[ -z ${DOMINUS_TARGET:-} && ":$PATH:" != *":$HOME/.local/bin:"* ]] || return 0
  local shell=${SHELL##*/} rc=$HOME/.bashrc
  [[ $shell == zsh ]] && rc=${ZDOTDIR:-$HOME}/.zshrc
  rc=${rc/#$HOME/\~}
  echo "==> ~/.local/bin isn't on your PATH yet, so this terminal can't find dominus or claude"
  if [[ $shell == bash && ! -e $HOME/.bash_profile && ! -e $HOME/.bash_login ]] && grep -qs '\.local/bin' "$HOME/.profile"; then
    echo "    Your next login adds it. For this terminal, run:"
    echo "      export PATH=\"\$HOME/.local/bin:\$PATH\""
  else
    echo "    Add it to $rc with:"
    echo "      echo 'export PATH=\"\$HOME/.local/bin:\$PATH\"' >> $rc && source $rc"
  fi
}

marketplace_dir() {
  "$(claude_cmd)" plugin marketplace list --json 2>/dev/null | "$NODE" -e '
    const list = JSON.parse(require("fs").readFileSync(0, "utf8"))
    const m = Array.isArray(list) && list.find(m => m?.name === process.argv[1])
    if (!m) process.exit(1)
    const source = typeof m.source === "object" ? (m.source?.path ?? m.source?.repo) : m.source
    console.log(m.installLocation ?? m.path ?? source ?? "")' "$1"
}

moved_market=0
ensure_marketplace() {
  local claude where
  claude=$(claude_cmd)
  if ! where=$(marketplace_dir "$MARKETPLACE"); then
    "$claude" plugin marketplace add "$MARKET_DIR"
    return
  fi
  if [[ -n $where && $where != "$MARKET_DIR" ]]; then
    echo "==> Claude Code's $MARKETPLACE marketplace: $where -> $MARKET_DIR, so dominus update and dominus use move it too"
    "$claude" plugin marketplace remove "$MARKETPLACE" || echo "    couldn't remove the old $MARKETPLACE marketplace: run claude plugin marketplace remove $MARKETPLACE" >&2
    "$claude" plugin marketplace add "$MARKET_DIR"
    moved_market=1
    return
  fi
  "$claude" plugin marketplace update "$MARKETPLACE"
}

install_plugin() {
  echo "==> Claude Code plugin $1"
  "$(claude_cmd)" plugin install "$1" --scope user
}

refresh_plugin() {
  echo "==> Claude Code plugin $1 (update)"
  "$(claude_cmd)" plugin update "$1" --scope user || echo "    couldn't update $1: run claude plugin update $1 --scope user" >&2
}

install_agy_plugin() {
  local from=$MARKET_DIR/plugins/antigravity agy stage
  agy=$(agy_cmd)
  stage=$(mktemp -d "${TMPDIR:-/tmp}/dominus-agy.XXXXXX")
  cp -R "$from/." "$stage/"
  [[ -d $stage/skills ]] || cp -R "$MARKET_DIR/plugins/dominus/skills" "$stage/skills"
  [[ -d $stage/references ]] || cp -R "$MARKET_DIR/plugins/dominus/references" "$stage/references"
  echo "==> AGY (Antigravity) plugin"
  if "$agy" plugin install "$stage"; then
    "$agy" plugin enable dominus || echo "    couldn't enable the AGY plugin: run agy plugin enable dominus" >&2
  else
    echo "    couldn't install the AGY plugin: run agy plugin install $from && agy plugin enable dominus" >&2
  fi
  rm -rf "$stage"
}

official=0
install_toolkit() {
  local claude
  claude=$(claude_cmd)
  echo "==> Claude Code plugin $1"
  if ((!official)) && ! marketplace_dir claude-plugins-official >/dev/null; then
    "$claude" plugin marketplace add anthropics/claude-plugins-official || true
  fi
  official=1
  "$claude" plugin install "$1" --scope user || echo "    couldn't install $1: run claude plugin install $1 --scope user" >&2
}

install_diagrams() {
  if [[ $KIND == dev ]]; then
    echo "==> diagram-pane's npm packages (npm ci)"
    (cd "$HERE/plugins/diagram-pane" && PATH="$PATH:$(dirname "$NODE")" npm ci --omit=dev --no-audit --no-fund >/dev/null)
  fi
  [[ " ${refresh[*]} " == *" $DIAGRAMS "* ]] || install_plugin "$DIAGRAMS"
}

usage() {
  cat <<'EOF'
dominus installer. In a git checkout it installs that checkout (dev mode);
in a release, the one-line installer runs it for you.

  ./install.sh                 asks what to set up (the first time), shows
                               what it will install, and installs it once you
                               say yes
  ./install.sh --reconfigure   asks every page again
  ./install.sh --yes           says yes to the review for you (no terminal)
  ./install.sh --dev           the same as ./install.sh, in a checkout
  ./install.sh --links         only the links: no questions, sudo or installers
  ./install.sh --desktop       only the desktop app: in a checkout its npm
                               packages when they changed and a build, then
                               Dominus in the app menu (it runs dominus), and
                               on Ubuntu the AppArmor profile Electron needs
                               to start (sudo, once)

The walkthrough (install/walkthrough, Node with @inquirer/prompts) first asks
whether to install the desktop app, then the editor and the external terminal
it opens (both with the desktop app only), restarting stopped agents, the
default folder, GitHub, GitLab or both (the logins the review checks), and,
optionally, the Jira login for Tickets.
dominusd, and the skills and hooks it needs from Claude Code (the dominus
plugin in plugins/dominus/), are always installed, with the diagram-pane
plugin (plugins/diagram-pane/) for the desktop app's Diagrams. Answers go to
the hub's Settings and to ~/.config/dominus/install.json, so a later run asks
nothing. Nothing is installed until you approve the review. In your Claude
settings only the plugins are added, to enabledPlugins.

Needs Node.js 24.15 or later in a checkout, built with TypeScript support
(the hub runs on it), on PATH or from fnm. Ubuntu's own nodejs package has no
TypeScript. A release brings its own Node.

~/.local/share/dominus holds versions/ (each release, and dev: a link to the
checkout) and current, a link to the one in use; ~/.local/bin/dominus opens,
updates and restarts it (dominus --help). An old link from
~/.local/share/dominus to a checkout becomes versions/dev. A folder already in
the way is moved into a timestamped backup folder outside this checkout
(~/.local/state/dominus/backups/<stamp>), so git clean never takes it.
  DOMINUS_TARGET=/path  with --links: a dry run that writes only under this,
                        standing in for $HOME: the links, the backups, the
                        blank prompt files it drops (.config/dominus/prompts)
                        and the copy of .env.example
                        (.config/dominus/.env)
  DOMINUS_BACKUP=/path  backup root (default ~/.local/state/dominus/backups)
EOF
}

mode=install
flags=()
parse_args() {
  local a
  for a in "$@"; do
    case "$a" in
      --links) mode=links flags+=(--links) ;;
      --dev) [[ $KIND == dev ]] || { echo "--dev needs a git checkout" >&2; exit 1; } ;;
      --desktop) mode=desktop ;;
      --reconfigure | --yes) flags+=("$a") ;;
      -h | --help)
        usage
        exit 0
        ;;
      *)
        echo "unknown argument: $a (--reconfigure, --yes, --dev, --links, --desktop)" >&2
        exit 1
        ;;
    esac
  done
  if [[ -n ${DOMINUS_TARGET:-} && $mode != links ]]; then
    echo "DOMINUS_TARGET only goes with --links: it moves where the links go, not what gets installed" >&2
    exit 1
  fi
}

run_walkthrough() {
  local status=0
  if [[ $mode != links ]]; then ensure_packages; fi
  "$NODE" "$HERE/install/walkthrough/main.ts" --plan "$1" --kind "$KIND" "${flags[@]}" || status=$?
  case $status in
    0) ;;
    10) exit 0 ;;
    *) exit "$status" ;;
  esac
}

apt=() toolkits=() refresh=() claude=0 plugin=0 agy_plugin=0 diagrams=0 old_sandbox=0 electron=0 desktop=keep
read_plan() {
  local step rest
  while read -r step rest; do
    case $step in
      apt) read -ra apt <<<"$rest" ;;
      old-sandbox) old_sandbox=1 ;;
      claude) claude=1 ;;
      plugin) plugin=1 ;;
      agy-plugin) agy_plugin=1 ;;
      refresh) refresh+=("$rest") ;;
      toolkit) toolkits+=("$rest") ;;
      diagrams) diagrams=1 ;;
      electron) electron=1 ;;
      desktop) desktop=$rest ;;
    esac
  done <"$1"
}

install_system() {
  if ((${#apt[@]})); then
    sudo -v
    echo "==> apt: ${apt[*]}"
    sudo apt-get update || echo "apt-get update failed (a broken source?): installing from the lists apt has" >&2
    sudo apt-get install -y "${apt[@]}"
  fi
  if ((old_sandbox)) && ! remove_old_sandbox; then
    echo "The old sandbox's files are still there. They do no harm: run ./install.sh again where sudo works to remove them" >&2
  fi
  if ((claude)); then
    echo "==> Claude Code"
    curl -fsSL https://claude.ai/install.sh | bash
  fi
}

BWRAP_COPY=/usr/local/libexec/dominus/bwrap
BWRAP_PROFILE=/etc/apparmor.d/dominus-bwrap
BWRAP_SETTINGS=/etc/claude-code/managed-settings.d/dominus.json

remove_old_sandbox() {
  local root=${DOMINUS_SYSTEM_ROOT:-}
  echo "==> Removing the files of the sandbox older versions of Dominus had (sudo)"
  sudo rm -f "$root$BWRAP_SETTINGS" || return 1
  if [[ -f $root$BWRAP_PROFILE ]]; then
    sudo apparmor_parser -R "$root$BWRAP_PROFILE" || echo "    AppArmor keeps the old profile until the next restart" >&2
    sudo rm -f "$root$BWRAP_PROFILE" || return 1
  fi
  sudo rm -f "$root$BWRAP_COPY" || return 1
}

install_plugins() {
  local id t
  if ((plugin || diagrams || ${#refresh[@]})); then ensure_marketplace; fi
  if ((moved_market)); then
    plugin=1 diagrams=1 refresh=()
  fi
  if ((plugin)); then install_plugin "$PLUGIN"; fi
  if ((diagrams)); then install_diagrams; fi
  for id in "${refresh[@]}"; do refresh_plugin "$id"; done
  for t in "${toolkits[@]}"; do install_toolkit "$t"; done
  if ((agy_plugin)); then install_agy_plugin; fi
}

OLD_DESKTOP=$DEST/.local/share/dominus-desktop
LAUNCHER_FILE=$DEST/.local/share/applications/dominus.desktop
DOMINUS_BIN=$DEST/.local/bin/dominus

desktop_electron() {
  if [[ $KIND == dev ]]; then
    printf '%s\n' "$HERE/desktop/node_modules/electron/dist/electron"
  else
    printf '%s\n' "$HERE/desktop/electron/electron"
  fi
}

electron_profile() {
  if [[ $KIND == dev ]]; then
    printf 'dominus-dev %s\n' "$HERE/desktop/node_modules/electron/dist/electron"
  else
    printf 'dominus %s\n' "$DEST/.local/share/dominus/versions/*/desktop/electron/electron"
  fi
}

session_data_dirs() {
  local dirs
  dirs=$(systemctl --user show-environment 2>/dev/null | sed -n 's/^XDG_DATA_DIRS=//p')
  printf '%s\n' "${dirs:-${XDG_DATA_DIRS-}}"
}

build_desktop() {
  local dir=$HERE/desktop
  if [[ $1 == install ]]; then
    echo "==> [desktop] npm ci"
    (cd "$dir" && PATH="$PATH:$(dirname "$NODE")" npm ci --no-audit --no-fund) || return 1
  fi
  echo "==> [desktop] build"
  (cd "$dir" && "$NODE" build.mjs) || return 1
  fetch_electron
}

fetch_electron() {
  local dir=$HERE/desktop
  if [[ ! -x $dir/node_modules/electron/dist/electron ]]; then
    echo "==> [electron] fetching Electron's binary"
    (cd "$dir" && "$NODE" node_modules/electron/install.js) || return 1
  fi
  if [[ ! -x $dir/node_modules/electron/dist/electron ]]; then
    echo "Electron's binary isn't in $dir/node_modules/electron/dist: run node node_modules/electron/install.js there and look at what it says" >&2
    return 1
  fi
}

install_electron() {
  local name glob
  if [[ $KIND == dev ]]; then
    if [[ ! $HERE/desktop/node_modules/.package-lock.json -nt $HERE/desktop/package-lock.json ]]; then
      echo "==> [electron] desktop/'s npm packages (npm ci), for the Electron that draws diagrams"
      (cd "$HERE/desktop" && PATH="$PATH:$(dirname "$NODE")" npm ci --no-audit --no-fund) || return 1
    fi
    fetch_electron || return 1
  elif [[ ! -x $(desktop_electron) ]]; then
    echo "This release has no Electron ($(desktop_electron) is missing)" >&2
    return 1
  fi
  read -r name glob < <(electron_profile)
  allow_electron_sandbox "$name" "$glob"
}

install_desktop() {
  local apps icons name glob version
  apps=$(dirname "$LAUNCHER_FILE")
  icons=$DEST/.local/share/icons/hicolor/scalable/apps
  if [[ $KIND == dev ]]; then
    build_desktop "$1" || return 1
  elif [[ ! -x $(desktop_electron) ]]; then
    echo "This release has no desktop app ($(desktop_electron) is missing)" >&2
    return 1
  fi
  read -r name glob < <(electron_profile)
  allow_electron_sandbox "$name" "$glob" || return 1
  mkdir -p "$apps" "$icons"
  ln -sfn "$DEST/.local/share/dominus/current/theme/dominus.svg" "$icons/dominus.svg"
  cat >"$LAUNCHER_FILE" <<EOF
[Desktop Entry]
Type=Application
Name=Dominus
Comment=Your Claude agents, monitors and approvals
Exec="$DOMINUS_BIN"
Icon=dominus
Terminal=false
StartupWMClass=dominus-desktop
Categories=Development;
EOF
  if [[ -d $OLD_DESKTOP ]]; then
    rm -rf "$OLD_DESKTOP"
    echo "  remove  ~/.local/share/dominus-desktop (the app now lives in each version)"
  fi
  if command -v kbuildsycoca6 >/dev/null && ! XDG_DATA_DIRS=$(session_data_dirs) kbuildsycoca6 >/dev/null 2>&1; then
    echo "KDE's app cache didn't refresh: run kbuildsycoca6 to see the new icon" >&2
  fi
  if command -v dbus-send >/dev/null && ! dbus-send --session --type=signal /KIconLoader org.kde.KIconLoader.iconChanged int32:0 2>/dev/null; then
    echo "KDE wasn't told the icon changed: log out and in to see it" >&2
  fi
  version=$(cat "$HERE/VERSION" 2>/dev/null || echo "?")
  echo "==> Done: Dominus desktop $version is in the app menu ($LAUNCHER_FILE); dominus opens it, dominus restart restarts it"
}

remove_desktop() {
  if grep -qsF -e "\"$HERE/desktop/" -e "\"$OLD_DESKTOP/" -e "\"$DOMINUS_BIN\"" "$LAUNCHER_FILE"; then
    rm "$LAUNCHER_FILE"
    echo "  unlink  ~/.local/share/applications/dominus.desktop (the desktop app is turned off)"
  fi
  if [[ -d $OLD_DESKTOP ]]; then
    rm -rf "$OLD_DESKTOP"
    echo "  remove  ~/.local/share/dominus-desktop (the desktop app is turned off)"
  fi
}

allow_electron_sandbox() {
  local name=$1 bin=$2 profile=/etc/apparmor.d/$1 text
  [[ $(cat /proc/sys/kernel/apparmor_restrict_unprivileged_userns 2>/dev/null) == 1 ]] || return 0
  if grep -qsF "\"$bin\"" "$profile"; then return 0; fi
  echo "==> [electron] AppArmor profile so Electron can sandbox itself: $profile (sudo)"
  text=$(
    cat <<EOF
# Written by dominus's install.sh. Like Ubuntu's profile for VS Code, it
# allows everything and only lets Electron make the user namespaces its
# sandbox needs. A release's path is a glob over every installed version,
# so an update needs no sudo.

abi <abi/4.0>,
include <tunables/global>

profile $name "$bin" flags=(unconfined) {
  userns,

  include if exists <local/$name>
}
EOF
  )
  if ! sudo apparmor_parser -r <<<"$text" || ! sudo tee "$profile" <<<"$text" >/dev/null; then
    echo "Electron can't start without that profile: run the installer again where sudo works" >&2
    return 1
  fi
}

main() {
  parse_args "$@"
  if ! NODE=$(usable_node); then
    node_missing "install.sh (the hub runs on it)" >&2
    exit 1
  fi
  if [[ $mode == desktop ]]; then
    if [[ $KIND == release ]]; then
      install_desktop keep
    elif [[ $HERE/desktop/node_modules/.package-lock.json -nt $HERE/desktop/package-lock.json ]]; then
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
  keep_data_readable
  install_system
  echo "==> [dominus] $KIND install -> $DEST/.local/share/dominus"
  bash "$HERE/install/links.sh"
  install_plugins
  if ((electron)) && ! install_electron; then
    echo "Diagrams can't draw without Dominus's Electron: run ./install.sh again" >&2
  fi
  case $desktop in
    install | build) install_desktop "$desktop" ;;
    off) remove_desktop ;;
  esac
  echo "==> Done"
  if [[ $mode == install ]]; then
    echo "    The review above shows each GitHub or GitLab login it checked, and the command for any that's missing."
    echo "    Tickets' Jira login is in Settings › Jira (or ./install.sh --reconfigure). README.md › Tokens has the details."
  fi
  path_hint
}

if [[ ${BASH_SOURCE[0]} == "$0" ]]; then main "$@"; fi
