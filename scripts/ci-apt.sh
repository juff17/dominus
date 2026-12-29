#!/usr/bin/env bash
set -euo pipefail

mirrors=${APT_MIRRORS:-/etc/apt/apt-mirrors.txt}
archives=${APT_ARCHIVES:-/var/cache/apt/archives}
debs=${APT_DEBS:-$HOME/.cache/ci-apt}
fresh=${RUNNER_TEMP:-/tmp}/ci-apt-fresh

usage() {
  echo "usage: ci-apt.sh key|install package..." >&2
  exit 2
}

within() { sudo timeout --kill-after=10 "$1" apt-get "${@:2}"; }

next_mirror() {
  local why="failed with exit $1" next="trying again"
  if [[ $1 == 124 || $1 == 137 ]]; then why="was too slow"; fi
  if [[ -e $mirrors ]] && (($(grep -c . "$mirrors") > 1)); then
    sudo sed -i 1d "$mirrors"
    next="using the next mirror"
  fi
  echo "::warning::apt-get $why, $next"
}

refresh() {
  within "${APT_UPDATE_LIMIT:-60}" update && return
  next_mirror $?
  within 180 update
}

download() {
  within "${APT_DOWNLOAD_LIMIT:-120}" install -y --download-only "$@" && return
  next_mirror $?
  within 180 update
  within 300 install -y --download-only "$@"
}

[[ $# -ge 2 ]] || usage
mode=$1
shift
case $mode in
  key)
    refresh
    touch "$fresh"
    uris=$(apt-get install -qq --print-uris "$@")
    printf 'key=%s\n' "$(sed -n "/^'/p" <<<"$uris" | sort | sha256sum | cut -c1-32)" >>"${GITHUB_OUTPUT:-/dev/stdout}"
    ;;
  install)
    shopt -s nullglob
    [[ -e $fresh ]] || refresh
    kept=("$debs"/*.deb)
    if ((${#kept[@]})); then sudo cp "${kept[@]}" "$archives/"; fi
    download "$@"
    if [[ -n ${APT_KEEP:-} ]]; then
      sudo apt-get autoclean -qq
      mkdir -p "$debs"
      if ((${#kept[@]})); then rm -f "${kept[@]}"; fi
      got=("$archives"/*.deb)
      if ((${#got[@]})); then cp "${got[@]}" "$debs/"; fi
    fi
    sudo apt-get install -y "$@"
    ;;
  *) usage ;;
esac
