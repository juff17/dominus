# shellcheck shell=bash
# Which Node.js can run this repo: version 26 or later (package.json's
# engines) that runs .ts files itself. Ubuntu's own node has no type
# stripping, and an older one may lack what the code uses. install.sh, test.sh
# and lib/core.sh all ask here, so they agree. Nothing here runs another
# program as it's sourced, and it needs nothing else from lib/.

DOMINUS_NODE_MAJOR=26

# node_fits <node>: whether that node can run this repo.
node_fits() {
  local major
  major=$("$1" -p '["strip", "transform"].includes(process.features.typescript) ? process.versions.node.split(".")[0] : 0' 2>/dev/null) || return 1
  [[ $major =~ ^[0-9]+$ ]] && ((major >= DOMINUS_NODE_MAJOR))
}

# fnm_nodes: the nodes fnm has installed, newest first.
fnm_nodes() {
  local n
  for n in "${FNM_DIR:-$HOME/.local/share/fnm}"/node-versions/*/installation/bin/node; do
    [[ -x $n ]] && printf '%s\n' "$n"
  done | sort -rV
}

# usable_node: prints the first node that fits, the one on PATH before fnm's
# newest. Fails when none does.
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
