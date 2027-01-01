# shellcheck shell=bash

LEFTOVERS=$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)/leftovers.mjs
WORK=

begin_run() {
  if [[ -n ${DOMINUS_TEST_RUN:-} ]]; then
    exec {keeper}</dev/null
    return
  fi
  WORK=$(mktemp -d "${TMPDIR:-/tmp}/dt.XXXXXX") || return
  node "$LEFTOVERS" begin "$WORK" "$$"
  exec {keeper}> >(exec setsid sh -c 'read -r _ || [ ! -e "$0" ] || exec "$@"' "$WORK" node "$LEFTOVERS" sweep "${WORK%/*}" >/dev/null 2>&1)
  export DOMINUS_TEST_RUN=$WORK TMPDIR=$WORK
}

end_run() {
  [[ -z $WORK ]] || node "$LEFTOVERS" end "$WORK" || true
}

owned() {
  local me=$BASHPID stat fields
  if read -r stat 2>/dev/null <"/proc/$me/stat"; then
    read -r -a fields <<<"${stat##*) }"
    echo "$me ${fields[19]}" >>"$DOMINUS_TEST_RUN/test-started"
  fi
  exec {keeper}>&-
  exec "$@"
}
