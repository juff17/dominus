#!/usr/bin/env bash
set -euo pipefail

usage() {
  cat <<'EOF'
npm run look                           lists the feature map: each screen, its code, routes and tests
npm run look -- approvals board        takes a screenshot of each view as it is now
npm run look -- --compare approvals    takes it before (at the branch's base) and after
npm run look -- all                    every view

It boots the app on fake data, so nothing of yours is touched. Screenshots, API
calls and logs go to ~/.local/state/agent-hub/runs/look-<branch>/. Pass the
screenshots to propose_open or propose_push as images.
EOF
}

root=$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)
# shellcheck source=../backend/bin/lib/node.sh
source "$root/backend/bin/lib/node.sh"
NODE=$(usable_node) || { node_missing scripts/look.sh >&2; exit 1; }
export PATH="${NODE%/*}:$PATH"

compare=
args=()
for a in "$@"; do
  case $a in
    -h | --help) usage; exit 0 ;;
    --compare) compare=1 ;;
    *) args+=("$a") ;;
  esac
done

if [[ ${#args[@]} -eq 0 || ${args[0]} == --json ]]; then
  [[ ${#args[@]} -eq 0 ]] && usage && echo
  exec node "$root/desktop/tests/look.mjs" "${args[@]}"
fi
if [[ ! -d $root/desktop/node_modules/electron/dist || ! -d $root/node_modules ]]; then
  echo "look needs the app's packages and Electron: run npm ci here and in desktop/, then node desktop/node_modules/electron/install.js" >&2
  exit 1
fi

branch=$(git -C "$root" branch --show-current)
runs=${XDG_STATE_HOME:-$HOME/.local/state}/agent-hub/runs/look-$(tr -c 'A-Za-z0-9\n' - <<<"${branch:-detached}")

shoot() {
  (cd "$1/desktop" && node build.mjs && tests/xvfb.sh node tests/look.mjs "${args[@]}" --out "$2")
}

if [[ -n $compare ]]; then
  base=$(git -C "$root" merge-base HEAD origin/main)
  old=$(mktemp -d "${TMPDIR:-/tmp}/dominus-look.XXXXXX")
  trap 'git -C "$root" worktree remove --force "$old/repo" 2>/dev/null; rm -rf "$old"' EXIT
  git -C "$root" worktree add --quiet --detach "$old/repo" "$base"
  ln -s "$root/node_modules" "$old/repo/node_modules"
  ln -s "$root/desktop/node_modules" "$old/repo/desktop/node_modules"
  for f in look features changed-repo; do
    [[ -f $old/repo/desktop/tests/$f.mjs ]] || cp "$root/desktop/tests/$f.mjs" "$old/repo/desktop/tests/$f.mjs"
  done
  echo "== before, at ${base:0:7}"
  shoot "$old/repo" "$runs/before" || echo "Some views don't open at the base: they may be new on this branch." >&2
  echo "== after"
  shoot "$root" "$runs/after"
else
  shoot "$root" "$runs"
fi
