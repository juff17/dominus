# shellcheck shell=bash

DOMINUS_NODE_MIN=24.15

keep_node_code() {
  export NODE_COMPILE_CACHE=${XDG_CACHE_HOME:-$HOME/.cache}/dominus/node
}

node_probe() {
  "$1" -p '(["strip", "transform"].includes(String(process.features.typescript)) ? "ts " : "no-ts ") + process.versions.node' 2>/dev/null
}

node_version_fits() {
  local have want
  IFS=. read -r -a have <<<"$1"
  IFS=. read -r -a want <<<"$DOMINUS_NODE_MIN"
  [[ ${have[0]:-} =~ ^[0-9]+$ && ${have[1]:-} =~ ^[0-9]+$ ]] || return 1
  ((have[0] > want[0] || (have[0] == want[0] && have[1] >= want[1])))
}

node_fits() {
  local ts version
  read -r ts version < <(node_probe "$1") || return 2
  [[ $ts == ts ]] && node_version_fits "$version"
}

node_unfit_reason() {
  local ts version
  if ! read -r ts version < <(node_probe "$1"); then
    printf '%s did not run\n' "$1"
  elif [[ $ts != ts ]]; then
    printf '%s (v%s) was built without TypeScript support, as Ubuntu'\''s nodejs package is\n' "$1" "$version"
  else
    printf '%s is v%s, older than %s\n' "$1" "$version" "$DOMINUS_NODE_MIN"
  fi
}

node_missing() {
  local n why=''
  n=$(command -v node) && why="; $(node_unfit_reason "$n")"
  printf '%s needs Node.js %s or later, built with TypeScript support%s. Install one with fnm (fnm install 24) or from nodejs.org.\n' "$1" "$DOMINUS_NODE_MIN" "$why"
}

fnm_nodes() {
  local n
  for n in "${FNM_DIR:-$HOME/.local/share/fnm}"/node-versions/*/installation/bin/node; do
    [[ -x $n ]] && printf '%s\n' "$n"
  done | sort -rV
}

bundled_node() {
  local n
  n=$(readlink -f "${BASH_SOURCE[0]}")
  n=${n%/backend/bin/lib/node.sh}/node/bin/node
  [[ -x $n ]] && printf '%s\n' "$n"
}

usable_node() {
  local n
  if n=$(bundled_node) && node_fits "$n"; then
    printf '%s\n' "$n"
    return 0
  fi
  if n=$(command -v node) && node_fits "$n"; then
    printf '%s\n' "$n"
    return 0
  fi
  while IFS= read -r n; do
    if node_fits "$n"; then
      printf '%s\n' "$n"
      return 0
    fi
  done < <(fnm_nodes)
  return 1
}
