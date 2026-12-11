#!/usr/bin/env bash
# Uploaded with each release as install.sh:
#   curl -fsSL https://github.com/juff17/dominus/releases/latest/download/install.sh | bash
set -euo pipefail

LATEST=${DOMINUS_LATEST_URL:-https://github.com/juff17/dominus/releases/latest/download/latest.json}
ROOT=${DOMINUS_HOME:-$HOME/.local/share/dominus}

say() { printf '==> %s\n' "$*"; }
die() {
  printf 'dominus install: %s\n' "$*" >&2
  exit 1
}

for tool in curl tar sha256sum; do
  command -v "$tool" >/dev/null || die "needs $tool"
done
[[ $(uname -s) == Linux && $(uname -m) == x86_64 ]] || die "Dominus releases are for Linux on x86-64 (this is $(uname -s) $(uname -m))"

field() { sed -n "s/.*\"$1\": *\"\\([^\"]*\\)\".*/\\1/p" <<<"$2" | head -n 1; }

say "Finding the newest Dominus release"
latest=$(curl -fsSL "$LATEST") || die "couldn't read $LATEST"
version=$(field version "$latest")
url=$(field url "$latest")
sum=$(field sha256 "$latest")
[[ $version =~ ^[0-9]+\.[0-9]+\.[0-9]+$ && $url == https://* && $sum =~ ^[0-9a-f]{64}$ ]] || die "$LATEST isn't a release description"

if [[ -L $ROOT ]]; then
  die "$ROOT links to a checkout: run ./install.sh there once, which turns it into a folder of versions, then this again"
fi
mkdir -p "$ROOT/versions"
work=$(mktemp -d "$ROOT/versions/.get-XXXXXX")
trap 'rm -rf "$work"' EXIT

say "Downloading Dominus $version"
curl -fL --progress-bar -o "$work/dominus.tar.gz" "$url" || die "couldn't download $url"
echo "$sum  $work/dominus.tar.gz" | sha256sum -c --quiet - || die "the download doesn't match its sha256: nothing was installed"

mkdir "$work/unpacked"
tar -xzf "$work/dominus.tar.gz" -C "$work/unpacked" --strip-components=1
[[ $(cat "$work/unpacked/VERSION") == "$version" ]] || die "the download says it's $(cat "$work/unpacked/VERSION"), not $version"
dest=$ROOT/versions/$version
if [[ -e $dest ]]; then mv "$dest" "$dest.replaced-$(date +%s)"; fi
mv "$work/unpacked" "$dest"

say "Dominus $version is in $dest; setting it up"
trap - EXIT
rm -rf "$work"
if { : </dev/tty; } 2>/dev/null; then
  exec "$dest/install.sh" "$@" </dev/tty
fi
exec "$dest/install.sh" "$@"
