#!/usr/bin/env bash
set -uo pipefail

usage() {
  cat <<'USAGE'
scripts/soak.sh <suite> [times] [--load]: run one test suite again and again, to bring out flaky tests.

  suite    any suite of ./test.sh, such as api or desktop
  times    how many runs in a row must pass (20)
  --load   keep every CPU busy meanwhile, as on a machine in use

It stops at the first run that fails and prints that run's output.
USAGE
}

load=false
args=()
for a in "$@"; do
  case $a in
    -h | --help) usage; exit 0 ;;
    --load) load=true ;;
    *) args+=("$a") ;;
  esac
done
suite=${args[0]:-}
times=${args[1]:-20}
if [[ -z $suite || ! $times =~ ^[1-9][0-9]*$ ]]; then
  usage >&2
  exit 2
fi

cd "$(dirname "$0")/.." || exit 1
out=$(mktemp)
busy=()
stop() {
  ((${#busy[@]} == 0)) || kill "${busy[@]}" 2>/dev/null
  rm -f "$out"
}
trap stop EXIT
trap 'exit 130' INT TERM
if $load; then
  for _ in $(seq "$(nproc)"); do
    (while :; do :; done) &
    busy+=($!)
  done
fi

for i in $(seq "$times"); do
  began=$SECONDS
  if ! ./test.sh "$suite" >"$out" 2>&1; then
    cat "$out"
    echo "soak: $suite failed on run $i of $times" >&2
    exit 1
  fi
  if grep '^skip: ' "$out" >&2; then
    echo "soak: $suite was skipped, so nothing was tested" >&2
    exit 1
  fi
  echo "soak: $suite run $i of $times passed in $((SECONDS - began)) s"
done
echo "soak: $suite passed $times times in a row"
