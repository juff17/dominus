#!/usr/bin/env bash
set -euo pipefail

ROOT=$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)
SLUG=${DOMINUS_RELEASE_REPO:-juff17/dominus}
ARCH=linux-x64
NODE_VERSION=24.24.0
DIST=$ROOT/dist

usage() {
  cat <<'USAGE'
scripts/release-build.sh: the build step of .github/workflows/release.yml and
of the nightly release test. It publishes nothing. scripts/release.sh is what
makes a release.

  scripts/release-build.sh [patch|minor|major|x.y.z]
      Builds this checkout into dist/, as it is or with that version in the
      build only.

Needs git, npm, curl, tar, sha256sum and Node 24.15 or later.
USAGE
}

say() { printf '==> %s\n' "$*"; }
die() {
  printf 'release build: %s\n' "$*" >&2
  exit 1
}

case ${1:-} in
  -h | --help)
    usage
    exit 0
    ;;
  -*) die "unknown option: $1 (scripts/release-build.sh --help)" ;;
esac

# shellcheck source=../backend/bin/lib/node.sh
source "$ROOT/backend/bin/lib/node.sh"
# shellcheck source=../backend/bin/lib/mcp-bundle.sh
source "$ROOT/backend/bin/lib/mcp-bundle.sh"
# shellcheck source=release-version.sh
source "$ROOT/scripts/release-version.sh"
NODE=$(usable_node) || die "$(node_missing release-build.sh)"
export PATH="${NODE%/*}:$PATH"

fetch_node() {
  local into=$1 cache=$DIST/.cache name=node-v$NODE_VERSION-$ARCH
  mkdir -p "$cache"
  if [[ ! -f $cache/$name.tar.xz ]]; then
    say "Node $NODE_VERSION ($ARCH)"
    curl -fsSL -o "$cache/SHASUMS256-$NODE_VERSION.txt" "https://nodejs.org/dist/v$NODE_VERSION/SHASUMS256.txt"
    curl -fsSL -o "$cache/$name.tar.xz.part" "https://nodejs.org/dist/v$NODE_VERSION/$name.tar.xz"
    mv "$cache/$name.tar.xz.part" "$cache/$name.tar.xz"
  fi
  (cd "$cache" && grep " $name.tar.xz\$" "SHASUMS256-$NODE_VERSION.txt" | sha256sum -c --quiet -) || die "Node's download doesn't match nodejs.org's checksum"
  mkdir -p "$into/node/bin"
  tar -xJf "$cache/$name.tar.xz" -C "$into/node" --strip-components=1 "$name/bin/node" "$name/LICENSE"
}

build() {
  local src=$1 v=$2 stage out tgz
  stage=$(mktemp -d "${TMPDIR:-/tmp}/dominus-release.XXXXXX")
  out=$stage/dominus-$v
  say "Building Dominus $v in $stage"
  (cd "$src" && npm ci --omit=dev --no-audit --no-fund >/dev/null)
  (cd "$src/desktop" && npm ci --no-audit --no-fund >/dev/null && "$NODE" build.mjs)
  build_mcp_bundle "$src/backend" "$NODE" || die "the MCP server didn't bundle"
  [[ -x $src/desktop/node_modules/electron/dist/electron ]] || (cd "$src/desktop" && "$NODE" node_modules/electron/install.js)
  (cd "$src/plugins/diagram-pane" && npm ci --omit=dev --no-audit --no-fund >/dev/null)
  mkdir -p "$out/desktop/app"
  for part in VERSION LICENSE README.md CHANGELOG.md .env.example install.sh package.json package-lock.json .claude-plugin backend install plugins theme node_modules; do
    [[ -e $src/$part ]] && cp -a "$src/$part" "$out/"
  done
  [[ -d $out/plugins/antigravity/skills ]] || cp -R "$out/plugins/dominus/skills" "$out/plugins/antigravity/skills"
  [[ -d $out/plugins/antigravity/references ]] || cp -R "$out/plugins/dominus/references" "$out/plugins/antigravity/references"
  (cd "$src/desktop" && npm pack --silent --pack-destination "$stage" >/dev/null)
  tar -xzf "$stage"/dominus-desktop-*.tgz -C "$out/desktop/app" --strip-components=1
  cp -a "$src/desktop/node_modules/electron/dist" "$out/desktop/electron"
  fetch_node "$out"
  printf '%s\n' "$v" >"$out/VERSION"
  mkdir -p "$DIST"
  tgz=dominus-$v-$ARCH.tar.gz
  tar -czf "$DIST/$tgz" -C "$stage" "dominus-$v"
  (cd "$DIST" && sha256sum "$tgz" >SHA256SUMS)
  "$NODE" -e 'const [v, slug, tgz, sum] = process.argv.slice(1); process.stdout.write(JSON.stringify({ version: v, url: "https://github.com/" + slug + "/releases/download/v" + v + "/" + tgz, sha256: sum }, null, 2) + "\n")' \
    "$v" "$SLUG" "$tgz" "$(cut -d' ' -f1 "$DIST/SHA256SUMS")" >"$DIST/latest.json"
  cp "$ROOT/install/get.sh" "$DIST/install.sh"
  rm -rf "$stage"
  say "Built $DIST/$tgz ($(du -h "$DIST/$tgz" | cut -f1))"
}

src=$(mktemp -d "${TMPDIR:-/tmp}/dominus-src.XXXXXX")
(cd "$ROOT" && git ls-files -z --cached --others --exclude-standard | tar --null --no-recursion --ignore-failed-read -cf - -T -) | tar -xf - -C "$src"
if [[ -n ${1:-} ]]; then
  v=$(next_version "$1") || exit 1
  set_version "$v" "$src"
fi
build "$src" "$(cat "$src/VERSION")"
rm -rf "$src"
