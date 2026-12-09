# shellcheck shell=bash

DOMINUS_NODE_MAJOR=26

node_fits() {
  local major
  major=$("$1" -p '["strip", "transform"].includes(process.features.typescript) ? process.versions.node.split(".")[0] : 0' 2>/dev/null) || return 1
  [[ $major =~ ^[0-9]+$ ]] && ((major >= DOMINUS_NODE_MAJOR))
}

fnm_nodes() {
  local n
  for n in "${FNM_DIR:-$HOME/.local/share/fnm}"/node-versions/*/installation/bin/node; do
    [[ -x $n ]] && printf '%s\n' "$n"
  done | sort -rV
}

usable_node() {
  local n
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
