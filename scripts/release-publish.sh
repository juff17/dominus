#!/usr/bin/env bash
set -euo pipefail

ROOT=$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)
SLUG=${DOMINUS_RELEASE_REPO:-juff17/dominus}

usage() {
  cat <<'USAGE'
scripts/release-publish.sh: the parts of .github/workflows/release.yml that
read and write GitHub Releases. scripts/release.sh is what makes a release.

  scripts/release-publish.sh --check vX.Y.Z
      Fails unless the tag is this checkout's version and isn't published yet.
  scripts/release-publish.sh vX.Y.Z folder
      Uploads the build in the folder as a draft GitHub Release, with the
      version's section of CHANGELOG.md as its notes, and publishes it last.
      Refused anywhere but in GitHub Actions.
USAGE
}

say() { printf '==> %s\n' "$*"; }
die() {
  printf 'release: %s\n' "$*" >&2
  exit 1
}

is_draft() {
  gh release list --repo "$SLUG" --limit 1000 --json tagName,isDraft --jq ".[] | select(.tagName == \"$1\") | .isDraft"
}

check() {
  local draft
  [[ $1 =~ ^v[0-9]+\.[0-9]+\.[0-9]+$ ]] || die "not a version tag: $1"
  [[ v$(cat "$ROOT/VERSION") == "$1" ]] || die "$1 is on a commit whose VERSION is $(cat "$ROOT/VERSION")"
  draft=$(is_draft "$1") || die "couldn't read the releases from GitHub"
  [[ $draft != *false* ]] || die "$1 is already published"
}

drop_draft() {
  [[ $(is_draft "$1") != true ]] || gh release delete "$1" --repo "$SLUG" --yes
}

publish() {
  local tag=$1 folder=$2 v=${1#v} notes
  [[ ${GITHUB_ACTIONS:-} == true ]] || die "only .github/workflows/release.yml publishes: run scripts/release.sh, or scripts/release.sh --publish-only $tag for a pushed tag"
  check "$tag"
  drop_draft "$tag" || die "couldn't delete the draft an earlier try left"
  notes=$(mktemp)
  "$ROOT/scripts/changelog/section.sh" "$v" <"$ROOT/CHANGELOG.md" >"$notes"
  say "Draft release $tag"
  gh release create "$tag" --repo "$SLUG" --verify-tag --draft --title "Dominus $v" --notes-file "$notes" \
    "$folder/dominus-$v-linux-x64.tar.gz" "$folder/SHA256SUMS" "$folder/latest.json" "$folder/install.sh" || {
    drop_draft "$tag" || true
    die "the upload failed, so $tag is not published"
  }
  say "Publishing $tag"
  gh release edit "$tag" --repo "$SLUG" --draft=false || [[ $(is_draft "$tag") == false ]] || {
    drop_draft "$tag" || true
    die "publishing $tag failed"
  }
  say "Live: https://github.com/$SLUG/releases/tag/$tag"
}

case ${1:-} in
  -h | --help | '') usage ;;
  --check) check "${2:-}" ;;
  -*) die "unknown option: $1 (scripts/release-publish.sh --help)" ;;
  *)
    [[ -d ${2:-} ]] || die "name the folder that holds the build"
    publish "$1" "$2"
    ;;
esac
