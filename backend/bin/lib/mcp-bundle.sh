# shellcheck shell=bash

mcp_bundle_current() {
  local backend=$1 newer
  [[ -s $backend/dist/mcp.mjs ]] || return 1
  newer=$(find "$backend" \( -name '*.ts' -o -name '*.json' \) ! -name '*.test.ts' -newer "$backend/dist/mcp.mjs" -print -quit 2>/dev/null) || return 1
  [[ -z $newer ]]
}

build_mcp_bundle() {
  local backend=$1 node=$2 started=$EPOCHREALTIME
  local esbuild=$backend/../desktop/node_modules/esbuild/bin/esbuild out=$backend/dist/mcp.mjs part=$backend/dist/.mcp.$BASHPID.mjs
  [[ -x $esbuild ]] || { echo "no esbuild in desktop/node_modules" >&2; return 2; }
  if mkdir -p "$backend/dist" &&
    PATH="${node%/*}:$PATH" "$esbuild" "$backend/mcp/server.ts" --bundle --platform=node --format=esm --target=node24 --log-level=error "--outfile=$part" >&2 &&
    touch -d "@${started/,/.}" "$part" && mv -f "$part" "$out"; then
    return 0
  fi
  rm -f "$part" 2>/dev/null
  return 1
}
