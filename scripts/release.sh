#!/usr/bin/env bash
set -euo pipefail

ROOT=$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)
SLUG=${DOMINUS_RELEASE_REPO:-juff17/dominus}
ARCH=linux-x64
NODE_VERSION=24.24.0
DIST=$ROOT/dist
POLL=${DOMINUS_RELEASE_POLL:-15}
CI_WAIT=3600
FUZZ_WAIT=7200
FUZZ_CASES=100000

usage() {
  cat <<'EOF'
scripts/release.sh: make a Dominus release, or a local build of one.

  scripts/release.sh patch|minor|major|x.y.z
      On main (or a release-* hotfix branch), clean and up to date with its
      remote: bumps VERSION, the desktop app's and both plugins' versions,
      gathers changelog.d/ into the new version's section of CHANGELOG.md,
      runs ./test.sh, and commits. On main it opens a release-vX.Y.Z PR, waits
      for its tests and the fuzz run to pass, and squash-merges it; then it
      tags vX.Y.Z on the merged commit, builds the release from the tag, pushes
      the tag, uploads a draft GitHub Release and publishes it last. On a
      release-* branch it pushes the branch, waits for the fuzz run, and pushes
      the tag directly. Nothing is published until every fuzzer passed 100,000
      cases on the very code being released.
  scripts/release.sh --resume vX.Y.Z
      Picks up a release from main that stopped after its commit: waits for the
      release-vX.Y.Z PR, merges it, tags, builds and publishes, and skips what
      is already done.
  scripts/release.sh --local
      Builds a release from the working tree into dist/, as it is: no
      version bump, no git, no GitHub. Install it with
      dominus install dist/dominus-<version>-linux-x64.tar.gz.
  scripts/release.sh --publish-only vX.Y.Z
      Builds the tag again, pushes it if it isn't yet, and uploads and
      publishes it: for a release that stopped after its tag was made.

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
const files = ['desktop/package.json', 'plugins/dominus/.claude-plugin/plugin.json', 'plugins/diagram-pane/.claude-plugin/plugin.json', 'plugins/antigravity/plugin.json']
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
  git -C "$ROOT" show "$1:CHANGELOG.md" | awk -v want="$2" '
    /^## \[/ { on = index($0, "## [" want "]") == 1; next }
    on' | sed -e '/./,$!d'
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

require_fuzz() {
  local commit tree title runs bad started='' again="scripts/release.sh $2" end=$((SECONDS + FUZZ_WAIT))
  commit=$(git -C "$ROOT" rev-parse "$1^{commit}") || die "there is no $1 here to fuzz"
  tree=$(git -C "$ROOT" rev-parse "$commit^{tree}")
  title="Fuzz $tree with $FUZZ_CASES cases"
  say "The fuzz run for $1"
  while ((SECONDS < end)); do
    if runs=$(gh run list --repo "$SLUG" --workflow fuzz.yml --event workflow_dispatch --branch main --limit 100 --json displayTitle,status,conclusion,url \
      --jq ".[] | select(.displayTitle == \"$title\") | \"\(.status) \(.conclusion) \(.url)\""); then
      bad=$(awk '$1 == "completed" && $2 != "success" { print $2, $3; exit }' <<<"$runs")
      [[ -z $bad ]] || die "the fuzz run on this code didn't pass ($bad), so nothing is published: fix what it found and release that, or, if GitHub cut it off, rerun it there and then run $again"
      if [[ -n $runs ]]; then
        awk '$1 != "completed" { exit 1 }' <<<"$runs" && return
      elif [[ -z $started ]]; then
        gh workflow run fuzz.yml --repo "$SLUG" --ref main -f commit="$commit" -f tree="$tree" -f cases="$FUZZ_CASES" >/dev/null || die "couldn't start the fuzz run: run $again"
        started=1
      fi
    fi
    sleep "$POLL"
  done
  die "the fuzz run on this code didn't finish in $((FUZZ_WAIT / 60)) minutes: once it passes, run $again"
}

is_draft() {
  gh release view "$1" --repo "$SLUG" --json isDraft --jq .isDraft 2>/dev/null || true
}

check_unpublished() {
  [[ $(is_draft "$1") != false ]] || die "$1 is already published"
}

drop_draft() {
  [[ $(is_draft "$1") != true ]] || gh release delete "$1" --repo "$SLUG" --yes >/dev/null 2>&1 || true
}

publish() {
  local tag=$1 notes
  require_fuzz "$tag" "--publish-only $tag"
  notes=$(mktemp)
  changelog_section "$tag" "${tag#v}" >"$notes"
  say "Draft release $tag"
  gh release create "$tag" --repo "$SLUG" --verify-tag --draft --title "Dominus ${tag#v}" --notes-file "$notes" \
    "$DIST/dominus-${tag#v}-$ARCH.tar.gz" "$DIST/SHA256SUMS" "$DIST/latest.json" "$DIST/install.sh" || {
    rm -f "$notes"
    drop_draft "$tag"
    die "the upload failed; the draft is deleted and $tag stays: run scripts/release.sh --publish-only $tag"
  }
  rm -f "$notes"
  say "Publishing $tag"
  gh release edit "$tag" --repo "$SLUG" --draft=false || {
    drop_draft "$tag"
    die "publishing failed; the draft is deleted and $tag stays: run scripts/release.sh --publish-only $tag"
  }
  say "Live: https://github.com/$SLUG/releases/tag/$tag"
}

wait_for_tests() {
  local pr=$1 tag=$2 sha last end=$((SECONDS + CI_WAIT))
  say "Waiting for the tests on $pr"
  while ((SECONDS < end)); do
    sha=$(gh pr view "$pr" --repo "$SLUG" --json headRefOid --jq .headRefOid) || sha=''
    last=''
    [[ -z $sha ]] || last=$(gh run list --repo "$SLUG" --workflow tests.yml --event pull_request --commit "$sha" --limit 1 --json status,conclusion,url \
      --jq '.[0] // empty | "\(.status) \(.conclusion) \(.url)"') || last=''
    case $last in
      "completed success "*) return ;;
      "completed "*) die "the tests didn't pass (${last#completed }), so $tag is not merged, tagged or published: rerun or fix them, then run scripts/release.sh --resume $tag" ;;
    esac
    sleep "$POLL"
  done
  die "the tests on $pr didn't finish in $((CI_WAIT / 60)) minutes: once they pass, run scripts/release.sh --resume $tag"
}

release_pr() {
  local tag=$1 pr_branch=release-$1 pr notes
  pr=$(gh pr list --repo "$SLUG" --base main --head "$pr_branch" --state all --json url,state --jq '[.[] | select(.state != "CLOSED")][0].url // empty') || die "couldn't read the PRs from GitHub: run scripts/release.sh --resume $tag"
  if [[ -z $pr ]]; then
    git -C "$ROOT" rev-parse -q --verify "refs/heads/$pr_branch" >/dev/null || die "there is no $pr_branch branch here and no PR for it"
    git -C "$ROOT" push --quiet -u origin "$pr_branch" >&2 || die "couldn't push $pr_branch: run scripts/release.sh --resume $tag"
    notes=$(mktemp)
    changelog_section "$pr_branch" "${tag#v}" >"$notes"
    pr=$(gh pr create --repo "$SLUG" --base main --head "$pr_branch" --title "Release $tag" --body-file "$notes") || {
      rm -f "$notes"
      die "couldn't open the PR for $pr_branch: run scripts/release.sh --resume $tag"
    }
    rm -f "$notes"
  fi
  printf '%s\n' "$pr"
}

ship() {
  local tag=$1 pr merged
  check_unpublished "$tag"
  say "The release PR for $tag"
  pr=$(release_pr "$tag") || exit 1
  if [[ $(gh pr view "$pr" --repo "$SLUG" --json state --jq .state) != MERGED ]]; then
    wait_for_tests "$pr" "$tag"
    git -C "$ROOT" fetch --quiet origin "release-$tag" || die "couldn't fetch release-$tag: run scripts/release.sh --resume $tag"
    require_fuzz FETCH_HEAD "--resume $tag"
    say "Merging $pr"
    gh pr merge "$pr" --repo "$SLUG" --squash --delete-branch || die "couldn't merge $pr: fix what GitHub says, then run scripts/release.sh --resume $tag"
  fi
  merged=$(gh pr view "$pr" --repo "$SLUG" --json mergeCommit --jq '.mergeCommit.oid // empty')
  [[ -n $merged ]] || die "GitHub hasn't named the merged commit yet: run scripts/release.sh --resume $tag"
  git -C "$ROOT" fetch --quiet origin main
  require_fuzz "$merged" "--resume $tag"
  if git -C "$ROOT" rev-parse -q --verify "refs/tags/$tag" >/dev/null; then
    [[ $(git -C "$ROOT" rev-parse "$tag^{commit}") == "$merged" ]] || die "$tag is already on another commit than the merged $merged"
  else
    git -C "$ROOT" tag -a "$tag" -m "Dominus ${tag#v}" "$merged"
  fi
  build_tag "$tag"
  say "Pushing $tag"
  git -C "$ROOT" push origin "$tag"
  publish "$tag"
}

release() {
  local old v tag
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
    git -C "$ROOT" checkout -- VERSION CHANGELOG.md desktop/package.json desktop/package-lock.json plugins/dominus/.claude-plugin/plugin.json plugins/diagram-pane/.claude-plugin/plugin.json plugins/antigravity/plugin.json
    die "the tests failed: nothing was committed"
  }
  [[ $branch != main ]] || git -C "$ROOT" checkout --quiet -b "release-$tag"
  git -C "$ROOT" add VERSION CHANGELOG.md desktop/package.json desktop/package-lock.json plugins/dominus/.claude-plugin/plugin.json plugins/diagram-pane/.claude-plugin/plugin.json plugins/antigravity/plugin.json
  git -C "$ROOT" rm -r --quiet changelog.d
  git -C "$ROOT" commit --quiet -m "Release $tag"
  if [[ $branch == main ]]; then
    git -C "$ROOT" checkout --quiet main
    ship "$tag"
    git -C "$ROOT" merge --quiet --ff-only origin/main
  else
    git -C "$ROOT" tag -a "$tag" -m "Dominus $v"
    say "Pushing $branch"
    git -C "$ROOT" push origin "$branch"
    require_fuzz "$tag" "--publish-only $tag"
    build_tag "$tag"
    say "Pushing $tag"
    git -C "$ROOT" push origin "$tag"
    publish "$tag"
  fi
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
  --resume)
    [[ ${2:-} == v* ]] || die "--resume needs a tag, such as v0.1.0"
    ship "$2"
    ;;
  --publish-only)
    [[ ${2:-} == v* ]] || die "--publish-only needs a tag, such as v0.1.0"
    git -C "$ROOT" rev-parse -q --verify "refs/tags/$2" >/dev/null || die "no tag $2 here"
    check_unpublished "$2"
    require_fuzz "$2" "--publish-only $2"
    build_tag "$2"
    git -C "$ROOT" push --quiet origin "$2"
    publish "$2"
    ;;
  -*) die "unknown option: $1 (scripts/release.sh --help)" ;;
  *) release "$1" ;;
esac
