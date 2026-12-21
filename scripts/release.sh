#!/usr/bin/env bash
set -euo pipefail

ROOT=$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)
SLUG=${DOMINUS_RELEASE_REPO:-juff17/dominus}
ARCH=linux-x64
NODE_VERSION=24.24.0
DIST=$ROOT/dist

usage() {
  cat <<'EOF'
scripts/release.sh: make a Dominus release, or a local build of one.

  scripts/release.sh patch|minor|major|x.y.z
      On main (or a release-* hotfix branch), clean and up to date with its
      remote: bumps VERSION, the desktop app's and both plugins' versions,
      gathers changelog.d/ into the new version's section of CHANGELOG.md,
      runs ./test.sh, and commits. On main it opens a release-$tag PR, waits
      for required checks, and squash-merges it; then it tags vX.Y.Z on the
      merged commit, builds the release from the tag, pushes the tag, uploads
      a draft GitHub Release and publishes it last. On a release-* branch it
      pushes the branch and tag directly.
  scripts/release.sh --local
      Builds a release from the working tree into dist/, as it is: no
      version bump, no git, no GitHub. Install it with
      dominus install dist/dominus-<version>-linux-x64.tar.gz.
  scripts/release.sh --publish-only vX.Y.Z
      Builds the tag again and uploads and publishes it: for a release whose
      upload failed after the tag was pushed.

Needs git, gh (logged in), curl, tar, sha256sum, npm and Node 24.15 or later.
EOF
}

say() { printf '==> %s\n' "$*"; }
die() {
  printf 'release: %s\n' "$*" >&2
  exit 1
}

# shellcheck source=../backend/bin/lib/node.sh
source "$ROOT/backend/bin/lib/node.sh"
# shellcheck source=../backend/bin/lib/mcp-bundle.sh
source "$ROOT/backend/bin/lib/mcp-bundle.sh"
NODE=$(usable_node) || die "$(node_missing release.sh)"
export PATH="${NODE%/*}:$PATH"

next_version() {
  "$NODE" - "$1" "$ROOT" <<'EOF'
const [want, root] = process.argv.slice(2)
const fs = require('node:fs')
const parse = v => (/^(\d+)\.(\d+)\.(\d+)$/.exec(v.trim()) || []).slice(1).map(Number)
const cmp = (a, b) => a[0] - b[0] || a[1] - b[1] || a[2] - b[2]
const now = parse(fs.readFileSync(`${root}/VERSION`, 'utf8'))
const plugins = ['dominus', 'diagram-pane'].map(p => parse(JSON.parse(fs.readFileSync(`${root}/plugins/${p}/.claude-plugin/plugin.json`, 'utf8')).version))
let next
if (want === 'major') next = [now[0] + 1, 0, 0]
else if (want === 'minor') next = [now[0], now[1] + 1, 0]
else if (want === 'patch') next = [now[0], now[1], now[2] + 1]
else next = parse(want.replace(/^v/, ''))
if (next.length !== 3) { console.error(`not a version: ${want}`); process.exit(1) }
for (const [name, v] of [['VERSION', now], ['the dominus plugin', plugins[0]], ['the diagram-pane plugin', plugins[1]]])
  if (v.length === 3 && cmp(next, v) <= 0) { console.error(`${next.join('.')} isn't newer than ${name} (${v.join('.')}): Claude Code only updates a plugin to a new version`); process.exit(1) }
console.log(next.join('.'))
EOF
}

set_version() {
  local v=$1
  printf '%s\n' "$v" >"$ROOT/VERSION"
  "$NODE" - "$v" "$ROOT" <<'EOF'
const [v, root] = process.argv.slice(2)
const fs = require('node:fs')
const files = ['desktop/package.json', 'plugins/dominus/.claude-plugin/plugin.json', 'plugins/diagram-pane/.claude-plugin/plugin.json']
for (const f of files) {
  const path = `${root}/${f}`
  const text = fs.readFileSync(path, 'utf8')
  const next = text.replace(/"version": "[^"]*"/, `"version": "${v}"`)
  if (next === text && !text.includes(`"version": "${v}"`)) throw new Error(`no version in ${f}`)
  fs.writeFileSync(path, next)
}
const lock = `${root}/desktop/package-lock.json`
const data = JSON.parse(fs.readFileSync(lock, 'utf8'))
data.version = v
data.packages[''].version = v
fs.writeFileSync(lock, `${JSON.stringify(data, null, 2)}\n`)
EOF
}

changelog_release() {
  "$NODE" "$ROOT/scripts/changelog/run.ts" "$1" "$(date +%Y-%m-%d)" || die "nothing was committed: fix the changelog first"
}

changelog_section() {
  awk -v want="$1" '
    /^## \[/ { if (on) exit; on = index($0, "## [" want "]") == 1; next }
    on' "$ROOT/CHANGELOG.md" | sed -e '/./,$!d'
}

check_branch() {
  [[ -z $(git -C "$ROOT" status --porcelain --untracked-files=no) ]] || die "the working tree has changes: commit or drop them first"
  branch=$(git -C "$ROOT" rev-parse --abbrev-ref HEAD)
  [[ $branch == main || $branch == release-* ]] || die "release from main, or from a release-* hotfix branch (this is $branch)"
  git -C "$ROOT" fetch --quiet origin
  [[ $(git -C "$ROOT" rev-parse HEAD) == $(git -C "$ROOT" rev-parse "origin/$branch" 2>/dev/null) ]] || die "$branch isn't the same as origin/$branch: pull or push first"
}

check_nightly() {
  local last
  last=$(gh run list --repo "$SLUG" --workflow tests.yml --branch "$branch" --limit 30 --json event,conclusion,status,url \
    --jq '[.[] | select(.event == "schedule" or .event == "workflow_dispatch")][0] // empty | "\(.status) \(.conclusion) \(.url)"') || die "couldn't read the last full test run from GitHub"
  [[ $last == "completed success "* ]] && return
  die "the last full test run on $branch didn't pass (${last:-there is none}): start one with gh workflow run tests.yml --ref $branch, and release once it passes"
}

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

build_tag() {
  local tag=$1 src
  src=$(mktemp -d "${TMPDIR:-/tmp}/dominus-src.XXXXXX")
  git -C "$ROOT" archive "$tag" | tar -x -C "$src"
  build "$src" "${tag#v}"
  rm -rf "$src"
}

publish() {
  local tag=$1 notes
  notes=$(mktemp)
  changelog_section "${tag#v}" >"$notes"
  say "Draft release $tag"
  gh release create "$tag" --repo "$SLUG" --draft --title "Dominus ${tag#v}" --notes-file "$notes" \
    "$DIST/dominus-${tag#v}-$ARCH.tar.gz" "$DIST/SHA256SUMS" "$DIST/latest.json" "$DIST/install.sh" || {
    rm -f "$notes"
    gh release delete "$tag" --repo "$SLUG" --yes >/dev/null 2>&1 || true
    die "the upload failed; the draft is deleted and $tag stays: run scripts/release.sh --publish-only $tag"
  }
  rm -f "$notes"
  say "Publishing $tag"
  gh release edit "$tag" --repo "$SLUG" --draft=false || {
    gh release delete "$tag" --repo "$SLUG" --yes >/dev/null 2>&1 || true
    die "publishing failed; the draft is deleted and $tag stays: run scripts/release.sh --publish-only $tag"
  }
  say "Live: https://github.com/$SLUG/releases/tag/$tag"
}

merge_via_pr() {
  local pr_branch=$1 tag=$2 v=$3 notes pr_url
  notes=$(mktemp)
  changelog_section "$v" >"$notes"
  say "Opening PR for $tag"
  pr_url=$(gh pr create --repo "$SLUG" --base "$branch" --head "$pr_branch" --title "Release $tag" --body-file "$notes") || {
    rm -f "$notes"
    die "couldn't open the release PR for $pr_branch"
  }
  rm -f "$notes"
  say "Waiting for checks on $pr_url"
  gh pr checks "$pr_url" --repo "$SLUG" --watch --fail-fast || die "checks failed on $pr_url; $tag was not tagged or published"
  say "Merging $pr_url"
  gh pr merge "$pr_url" --repo "$SLUG" --squash --delete-branch || die "couldn't merge $pr_url; merge it, pull $branch, then tag and run scripts/release.sh --publish-only $tag"
  git -C "$ROOT" checkout --quiet "$branch"
  git -C "$ROOT" pull --ff-only --quiet origin "$branch"
}

release() {
  local old v tag pr_branch
  check_branch
  check_nightly
  old=$(cat "$ROOT/VERSION")
  v=$(next_version "$1") || exit 1
  tag=v$v
  say "Dominus $old -> $v"
  changelog_release "$v"
  set_version "$v"
  say "Tests"
  "$ROOT/test.sh" || {
    git -C "$ROOT" checkout -- VERSION CHANGELOG.md desktop/package.json desktop/package-lock.json plugins/dominus/.claude-plugin/plugin.json plugins/diagram-pane/.claude-plugin/plugin.json
    die "the tests failed: nothing was committed"
  }
  if [[ $branch == main ]]; then
    pr_branch=release-$tag
    git -C "$ROOT" checkout --quiet -b "$pr_branch"
    git -C "$ROOT" add VERSION CHANGELOG.md desktop/package.json desktop/package-lock.json plugins/dominus/.claude-plugin/plugin.json plugins/diagram-pane/.claude-plugin/plugin.json
    git -C "$ROOT" rm -r --quiet changelog.d
    git -C "$ROOT" commit --quiet -m "Release $tag"
    say "Pushing $pr_branch"
    git -C "$ROOT" push -u origin "$pr_branch"
    merge_via_pr "$pr_branch" "$tag" "$v"
    git -C "$ROOT" tag -a "$tag" -m "Dominus $v"
    build_tag "$tag"
    say "Pushing $tag"
    git -C "$ROOT" push origin "$tag"
  else
    git -C "$ROOT" add VERSION CHANGELOG.md desktop/package.json desktop/package-lock.json plugins/dominus/.claude-plugin/plugin.json plugins/diagram-pane/.claude-plugin/plugin.json
    git -C "$ROOT" rm -r --quiet changelog.d
    git -C "$ROOT" commit --quiet -m "Release $tag"
    git -C "$ROOT" tag -a "$tag" -m "Dominus $v"
    build_tag "$tag"
    say "Pushing $branch and $tag"
    git -C "$ROOT" push origin "$branch" "$tag"
  fi
  publish "$tag"
  say "Done: Dominus $old -> $v"
}

case ${1:-} in
  -h | --help | '') usage ;;
  --local)
    src=$(mktemp -d "${TMPDIR:-/tmp}/dominus-src.XXXXXX")
    (cd "$ROOT" && git ls-files -z --cached --others --exclude-standard | tar --null --no-recursion --ignore-failed-read -cf - -T -) | tar -xf - -C "$src"
    build "$src" "$(cat "$ROOT/VERSION")"
    rm -rf "$src"
    ;;
  --publish-only)
    [[ ${2:-} == v* ]] || die "--publish-only needs a tag, such as v0.1.0"
    git -C "$ROOT" rev-parse -q --verify "refs/tags/$2" >/dev/null || die "no tag $2 here"
    build_tag "$2"
    publish "$2"
    ;;
  -*) die "unknown option: $1 (scripts/release.sh --help)" ;;
  *) release "$1" ;;
esac
