#!/usr/bin/env bash
set -euo pipefail

ROOT=$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)
SLUG=${DOMINUS_RELEASE_REPO:-juff17/dominus}
ARCH=linux-x64
NODE_VERSION=24.24.0
DIST=$ROOT/dist
POLL=${DOMINUS_RELEASE_POLL:-15}
CI_WAIT=3600
RELEASE_WAIT=7200
START_WAIT=${DOMINUS_RELEASE_START_WAIT:-120}

usage() {
  cat <<'EOF'
scripts/release.sh: make a Dominus release, or a local build of one.

  scripts/release.sh patch|minor|major|x.y.z
      On main (or a release-* hotfix branch), clean, up to date with its
      remote, and with a full tests.yml run that passed on its newest commit:
      bumps VERSION, the desktop app's and both plugins' versions,
      gathers changelog.d/ into the new version's section of CHANGELOG.md,
      runs ./test.sh, and commits. On main it opens a release-vX.Y.Z PR, waits
      for its tests run to pass, squash-merges it, and pushes the tag vX.Y.Z on
      the merged commit. On a release-* branch it pushes the branch and tag
      directly. The tag starts .github/workflows/release.yml, which builds the
      release, installs, upgrades and rolls back that build
      (scripts/release-test.sh) and publishes it. This waits for that run and
      says how it went.
  scripts/release.sh --resume vX.Y.Z
      Picks up a release from main that stopped after its commit: waits for the
      release-vX.Y.Z PR, merges it, pushes the tag and has it published, and
      skips what is already done.
  scripts/release.sh --local [patch|minor|major|x.y.z]
      Builds a release from the working tree into dist/, as it is or with
      that version in the build only: no git, no GitHub. Install it with
      dominus install dist/dominus-<version>-linux-x64.tar.gz.
  scripts/release.sh --publish-only vX.Y.Z
      Has a pushed tag published: follows its release run, and starts a failed
      one again. A build that is already made is tested and published as it is.

Nothing is published until scripts/release-test.sh passes on its build.

Needs git, gh (logged in), npm and Node 24.15 or later. --local needs curl,
tar and sha256sum too.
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
const plugins = ['dominus/.claude-plugin', 'diagram-pane/.claude-plugin', 'antigravity'].map(p => [`the ${p.split('/')[0]} plugin`, parse(JSON.parse(fs.readFileSync(`${root}/plugins/${p}/plugin.json`, 'utf8')).version)])
const taken = [['VERSION', now], ...plugins].filter(([, v]) => v.length === 3)
const top = taken.map(([, v]) => v).sort(cmp).at(-1) ?? now
let next
if (want === 'major') next = [top[0] + 1, 0, 0]
else if (want === 'minor') next = [top[0], top[1] + 1, 0]
else if (want === 'patch') next = [top[0], top[1], top[2] + 1]
else next = parse(want.replace(/^v/, ''))
if (next.length !== 3) { console.error(`not a version: ${want}`); process.exit(1) }
for (const [name, v] of taken)
  if (cmp(next, v) <= 0) { console.error(`${next.join('.')} isn't newer than ${name} (${v.join('.')}): Claude Code only updates a plugin to a new version`); process.exit(1) }
console.log(next.join('.'))
EOF
}

set_version() {
  local v=$1 root=${2:-$ROOT}
  printf '%s\n' "$v" >"$root/VERSION"
  "$NODE" - "$v" "$root" <<'EOF'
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
  git -C "$ROOT" show "$1:CHANGELOG.md" | "$ROOT/scripts/changelog/section.sh" "$2"
}

check_branch() {
  [[ -z $(git -C "$ROOT" status --porcelain --untracked-files=no) ]] || die "the working tree has changes: commit or drop them first"
  branch=$(git -C "$ROOT" rev-parse --abbrev-ref HEAD)
  [[ $branch == main || $branch == release-* ]] || die "release from main, or from a release-* hotfix branch (this is $branch)"
  git -C "$ROOT" fetch --quiet origin
  [[ $(git -C "$ROOT" rev-parse HEAD) == $(git -C "$ROOT" rev-parse "origin/$branch" 2>/dev/null) ]] || die "$branch isn't the same as origin/$branch: pull or push first"
}

check_tested() {
  local head runs red start
  head=$(git -C "$ROOT" rev-parse HEAD)
  start="gh workflow run tests.yml --ref $branch"
  runs=$(gh run list --repo "$SLUG" --workflow tests.yml --branch "$branch" --commit "$head" --limit 50 --json event,conclusion,status,url \
    --jq '.[] | "\(.event) \(.status) \(.conclusion) \(.url)"') || die "couldn't read the test runs of ${head:0:12} from GitHub"
  red=$(grep -E ' completed (failure|timed_out|startup_failure) ' <<<"$runs" | head -n 1) || true
  [[ -z $red ]] || die "a test run on ${head:0:12} failed (${red##* }): fix it on $branch, or rerun its failed jobs if a test is flaky, and release once it passes"
  grep -qE '^(schedule|workflow_dispatch) completed success ' <<<"$runs" && return
  die "no full test run has passed on ${head:0:12}, the commit to release: start one with $start, and release once it passes"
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

is_draft() {
  gh release list --repo "$SLUG" --limit 1000 --json tagName,isDraft --jq ".[] | select(.tagName == \"$1\") | .isDraft"
}

check_unpublished() {
  local draft
  draft=$(is_draft "$1") || die "couldn't read the releases from GitHub"
  [[ $draft != *false* ]] || die "$1 is already published"
}

newest_run() {
  gh api "repos/$SLUG/actions/workflows/release.yml/runs?branch=$1&per_page=1" \
    --jq '.workflow_runs[0] // empty | "\(.id) \(.run_attempt) \(.status) \(.html_url) \(.conclusion)"'
}

start_run() {
  say "Starting the release run of $1"
  gh workflow run release.yml --repo "$SLUG" --ref "$1" || die "couldn't start the release run of $1: run scripts/release.sh --publish-only $1"
}

follow_run() {
  local tag=$1 before=$2 old='' started='' seen='' unread='' run id attempt status url conclusion draft
  local again="scripts/release.sh --publish-only $tag" start_by=$((SECONDS + START_WAIT)) end=$((SECONDS + RELEASE_WAIT))
  read -r id attempt status url conclusion <<<"$before"
  if [[ $status == completed ]]; then
    old="$id $attempt"
    say "Starting what didn't pass in $url again"
    gh run rerun "$id" --repo "$SLUG" --failed || start_run "$tag"
    started=1
  fi
  while ((SECONDS < end)); do
    if ! run=$(newest_run "$tag"); then
      unread=1
      start_by=$((SECONDS + START_WAIT))
      sleep "$POLL"
      continue
    fi
    unread=''
    read -r id attempt status url conclusion <<<"$run"
    if [[ -n $id && "$id $attempt" != "$old" ]]; then
      [[ $seen == "$id $attempt" ]] || say "GitHub builds, tests and publishes $tag: $url"
      seen="$id $attempt"
      case "$status $conclusion" in
        'completed success')
          say "Live: https://github.com/$SLUG/releases/tag/$tag"
          return
          ;;
        completed*)
          draft=$(is_draft "$tag") || die "the release run of $tag ended in $conclusion, and GitHub didn't say whether $tag is published: look at $url, then run $again"
          if [[ $draft == *false* ]]; then
            say "Live, though its newest run ended in $conclusion ($url): https://github.com/$SLUG/releases/tag/$tag"
            return
          fi
          die "the release run of $tag ended in $conclusion, so $tag is a tag with nothing published: $url
If the network, Docker or GitHub was at fault, run $again
If the build is, leave the tag, fix the build and release the next version"
          ;;
      esac
    elif [[ -z $seen ]] && ((SECONDS >= start_by)); then
      [[ -z $started ]] || die "GitHub shows no new release run of $tag: look at https://github.com/$SLUG/actions/workflows/release.yml, then run $again"
      start_run "$tag"
      started=1
      start_by=$((SECONDS + START_WAIT))
    fi
    sleep "$POLL"
  done
  [[ -z $unread ]] || die "couldn't read the release runs of $tag from GitHub: check gh auth status, then run $again"
  die "the release run of $tag didn't finish in $((RELEASE_WAIT / 60)) minutes: to follow it again, run $again"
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

behind_main() {
  gh api "repos/$SLUG/compare/main...release-$1" --jq .behind_by || die "couldn't compare release-$1 with main on GitHub: run scripts/release.sh --resume $1"
}

test_on_newest_main() {
  local pr=$1 tag=$2 behind
  for _ in 1 2 3 4 5; do
    behind=$(behind_main "$tag") || exit 1
    if ((behind > 0)); then
      say "Bringing $pr up to date with main"
      gh pr update-branch "$pr" --repo "$SLUG" || die "couldn't bring $pr up to date with main: fix what GitHub says, then run scripts/release.sh --resume $tag"
      for _ in $(seq 20); do
        behind=$(behind_main "$tag") || exit 1
        ((behind > 0)) || break
        sleep "$POLL"
      done
    fi
    wait_for_tests "$pr" "$tag"
    behind=$(behind_main "$tag") || exit 1
    ((behind > 0)) || return 0
  done
  die "main keeps moving, so $pr is always behind it: stop merging, then run scripts/release.sh --resume $tag"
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
  local tag=$1 pr merged before
  check_unpublished "$tag"
  say "The release PR for $tag"
  pr=$(release_pr "$tag") || exit 1
  if [[ $(gh pr view "$pr" --repo "$SLUG" --json state --jq .state) != MERGED ]]; then
    test_on_newest_main "$pr" "$tag"
    say "Merging $pr"
    gh pr merge "$pr" --repo "$SLUG" --squash --delete-branch || die "couldn't merge $pr: fix what GitHub says, then run scripts/release.sh --resume $tag"
  fi
  merged=$(gh pr view "$pr" --repo "$SLUG" --json mergeCommit --jq '.mergeCommit.oid // empty')
  [[ -n $merged ]] || die "GitHub hasn't named the merged commit yet: run scripts/release.sh --resume $tag"
  git -C "$ROOT" fetch --quiet origin main
  if git -C "$ROOT" rev-parse -q --verify "refs/tags/$tag" >/dev/null; then
    [[ $(git -C "$ROOT" rev-parse "$tag^{commit}") == "$merged" ]] || die "$tag is already on another commit than the merged $merged"
  else
    git -C "$ROOT" tag -a "$tag" -m "Dominus ${tag#v}" "$merged"
  fi
  before=$(newest_run "$tag") || die "couldn't read the release runs from GitHub: run scripts/release.sh --resume $tag"
  say "Pushing $tag"
  git -C "$ROOT" push origin "refs/tags/$tag" || die "couldn't push $tag: run scripts/release.sh --resume $tag"
  follow_run "$tag" "$before"
}

release() {
  local old v tag
  check_branch
  check_tested
  old=$(cat "$ROOT/VERSION")
  v=$(next_version "$1") || exit 1
  tag=v$v
  say "Dominus $old -> $v"
  changelog_release "$v"
  set_version "$v"
  say "Tests"
  "$ROOT/test.sh" || {
    git -C "$ROOT" checkout --quiet -- VERSION CHANGELOG.md desktop/package.json desktop/package-lock.json plugins/dominus/.claude-plugin/plugin.json plugins/diagram-pane/.claude-plugin/plugin.json plugins/antigravity/plugin.json
    die "the tests above failed: nothing was committed"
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
    say "Pushing $branch and $tag"
    git -C "$ROOT" push --atomic origin "$branch" "$tag" || die "couldn't push them: run git push --atomic origin $branch $tag, then scripts/release.sh --publish-only $tag"
    follow_run "$tag" ''
  fi
  say "Done: Dominus $old -> $v"
}

case ${1:-} in
  -h | --help | '') usage ;;
  --local)
    src=$(mktemp -d "${TMPDIR:-/tmp}/dominus-src.XXXXXX")
    (cd "$ROOT" && git ls-files -z --cached --others --exclude-standard | tar --null --no-recursion --ignore-failed-read -cf - -T -) | tar -xf - -C "$src"
    if [[ -n ${2:-} ]]; then
      v=$(next_version "$2") || exit 1
      set_version "$v" "$src"
    fi
    build "$src" "$(cat "$src/VERSION")"
    rm -rf "$src"
    ;;
  --resume)
    [[ ${2:-} == v* ]] || die "--resume needs a tag, such as v0.1.0"
    ship "$2"
    ;;
  --publish-only)
    [[ ${2:-} == v* ]] || die "--publish-only needs a tag, such as v0.1.0"
    check_unpublished "$2"
    git -C "$ROOT" ls-remote --exit-code --tags origin "refs/tags/$2" >/dev/null || die "couldn't find the tag $2 on GitHub: push it first"
    before=$(newest_run "$2") || die "couldn't read the release runs from GitHub"
    follow_run "$2" "$before"
    ;;
  -*) die "unknown option: $1 (scripts/release.sh --help)" ;;
  *) release "$1" ;;
esac
