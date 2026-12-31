#!/usr/bin/env bash
set -euo pipefail

PASS=$1
USER_HOME=/home/tester

say() { printf -- '-> %s\n' "$*"; }

quietly() {
  local out
  out=$("$@" 2>&1) || {
    printf 'FAIL %s\n%s\n' "$*" "$out" >&2
    exit 1
  }
}

say "Setting up a user with sudo and Claude Code"
export DEBIAN_FRONTEND=noninteractive
quietly apt-get update -qq
quietly apt-get install -y -qq ca-certificates curl git openssl sudo
[[ $PASS != upgrade ]] || quietly apt-get install -y -qq libasound2t64 libgbm1 libgtk-3-0t64 libnss3 xauth xvfb
useradd --create-home --shell /bin/bash tester
echo 'tester ALL=(ALL) NOPASSWD: ALL' >/etc/sudoers.d/tester
install -d -m 700 -o tester -g tester "/run/user/$(id -u tester)"
if ! command -v apparmor_parser >/dev/null; then
  mkdir -p /etc/apparmor.d
  printf '#!/bin/sh\nexit 0\n' >/usr/sbin/apparmor_parser
  chmod 755 /usr/sbin/apparmor_parser
fi

say "Serving the build over https"
site=/srv/release
mkdir -p "$site/node"
tar -xzf "/build/dominus-$VERSION-linux-x64.tar.gz" -C "$site/node" --strip-components=3 "dominus-$VERSION/node/bin/node"
quietly openssl req -x509 -newkey rsa:2048 -nodes -days 2 -subj /CN=localhost -addext subjectAltName=DNS:localhost \
  -keyout "$site/key.pem" -out "$site/cert.pem"
cp "$site/cert.pem" /usr/local/share/ca-certificates/release-test.crt
quietly update-ca-certificates
"$site/node/node" /test/serve.mjs "$site" /build &
for _ in $(seq 50); do
  curl -fsS -o /dev/null https://localhost:8443/latest.json 2>/dev/null && break
  sleep 0.1
done
curl -fsS -o /dev/null https://localhost:8443/latest.json

exec runuser -u tester -- env -i \
  HOME="$USER_HOME" USER=tester LOGNAME=tester SHELL=/bin/bash LANG=C.UTF-8 TERM=dumb \
  PATH="$USER_HOME/.local/bin:/usr/local/bin:/usr/bin:/bin" \
  XDG_RUNTIME_DIR="/run/user/$(id -u tester)" NODE_EXTRA_CA_CERTS=/usr/local/share/ca-certificates/release-test.crt \
  SLUG="$SLUG" VERSION="$VERSION" PREVIOUS="$PREVIOUS" \
  bash -c 'cd && exec bash /test/passes.sh "$1"' passes "$PASS"
