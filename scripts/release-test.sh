#!/usr/bin/env bash
set -euo pipefail

ROOT=$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)
SLUG=${DOMINUS_RELEASE_REPO:-juff17/dominus}
IMAGE=ubuntu:26.04
LIMIT=30m

usage() {
  cat <<'USAGE'
scripts/release-test.sh: install, upgrade and roll back a built release on clean machines.

  scripts/release-test.sh [--previous x.y.z] [folder]
      Tests the build in the folder, dist/ by default, as scripts/release.sh
      or scripts/release.sh --local left it. Two passes run at once, each in
      a new Ubuntu container:
        install   the build's own one-line installer, then the same again
        upgrade   the previous release from GitHub, with changed settings,
                  todos and a .env, then dominus update to the build and
                  dominus rollback. The todos, the .env and every setting
                  saved before are compared after each.
      The previous release is the newest published one older than the build,
      unless --previous names another.

Exits 0 when both passes pass. Needs docker, curl and gh (logged in).
docs/release-testing.md lists what is still tested by hand.
USAGE
}

say() { printf '==> %s\n' "$*"; }
die() {
  printf 'release test: %s\n' "$*" >&2
  exit 1
}

previous='' folder=$ROOT/dist
while (($#)); do
  case $1 in
    -h | --help)
      usage
      exit 0
      ;;
    --previous)
      previous=${2:-}
      [[ $previous =~ ^[0-9]+\.[0-9]+\.[0-9]+$ ]] || die "--previous needs a version, such as 0.4.0"
      shift
      ;;
    -*) die "unknown option: $1 (scripts/release-test.sh --help)" ;;
    *) folder=$1 ;;
  esac
  shift
done

docker info >/dev/null 2>&1 || die "Docker isn't running, or this user can't use it"
for f in latest.json install.sh; do
  [[ -f $folder/$f ]] || die "$folder has no $f: build one with scripts/release.sh --local"
done
folder=$(cd "$folder" && pwd)
version=$(sed -n 's/.*"version": *"\([^"]*\)".*/\1/p' "$folder/latest.json")
[[ $version =~ ^[0-9]+\.[0-9]+\.[0-9]+$ ]] || die "$folder/latest.json names no version"
[[ -f $folder/dominus-$version-linux-x64.tar.gz ]] || die "$folder has no dominus-$version-linux-x64.tar.gz"
url=https://github.com/$SLUG/releases/download/v$version/dominus-$version-linux-x64.tar.gz
grep -qF "\"url\": \"$url\"" "$folder/latest.json" || die "$folder/latest.json should send updates to $url"

older_than() {
  { cat; printf '%s\n' "$1"; } | sort -Vu | awk -v v="$1" '$0 == v { exit } { last = $0 } END { print last }'
}

if [[ -z $previous ]]; then
  published=$(gh release list --repo "$SLUG" --exclude-drafts --exclude-pre-releases --limit 200 --json tagName --jq '.[].tagName') || die "couldn't read the releases from GitHub"
  previous=$(sed -n 's/^v\([0-9]*\.[0-9]*\.[0-9]*\)$/\1/p' <<<"$published" | older_than "$version")
  [[ -n $previous ]] || die "no published release is older than $version: name one with --previous"
fi

box=dominus-release-test-$$
trap 'docker rm --force "$box-install" "$box-upgrade" >/dev/null 2>&1 || true' EXIT

pass() {
  timeout "$LIMIT" docker run --rm --init --name "$box-$1" \
    --volume "$folder:/build:ro" --volume "$ROOT/scripts/release-test:/test:ro" \
    --env "SLUG=$SLUG" --env "VERSION=$version" --env "PREVIOUS=$previous" \
    "$IMAGE" bash /test/machine.sh "$1" 2>&1 | sed -u "s/^/$1 | /"
}

say "Dominus $version, with $previous as the previous release, on new $IMAGE machines"
docker pull --quiet "$IMAGE" >/dev/null || die "couldn't pull $IMAGE"
pass install &
install=$!
pass upgrade &
upgrade=$!
failed=()
ended() {
  local code=0
  wait "$2" || code=$?
  case $code in
    0) ;;
    124) failed+=("$1 (still running after $LIMIT)") ;;
    *) failed+=("$1") ;;
  esac
}
ended install "$install"
ended upgrade "$upgrade"
((${#failed[@]} == 0)) || die "FAILED: $(printf '%s, ' "${failed[@]}")for Dominus $version (previous release $previous)"
say "PASSED: Dominus $version installs, upgrades from $previous and rolls back"
