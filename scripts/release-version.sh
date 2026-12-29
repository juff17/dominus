# shellcheck shell=bash

next_version() {
  "$NODE" - "$1" "$ROOT" <<'EOF'
const [want, root] = process.argv.slice(2)
const fs = require('node:fs')
const parse = v => (/^(\d+)\.(\d+)\.(\d+)$/.exec(v.trim()) || []).slice(1).map(Number)
const cmp = (a, b) => a[0] - b[0] || a[1] - b[1] || a[2] - b[2]
const now = parse(fs.readFileSync(`${root}/VERSION`, 'utf8'))
const plugins = ['dominus/.claude-plugin', 'diagram-pane/.claude-plugin', 'antigravity'].map(p => [`the ${p.split('/')[0]} plugin`, parse(JSON.parse(fs.readFileSync(`${root}/plugins/${p}/plugin.json`, 'utf8')).version)])
const taken = [['VERSION', now], ...plugins].filter(([, v]) => v.length === 3)
const top = taken.map(([, v]) => v).sort(cmp).at(-1) ?? now
let next
if (want === 'major') next = [top[0] + 1, 0, 0]
else if (want === 'minor') next = [top[0], top[1] + 1, 0]
else if (want === 'patch') next = [top[0], top[1], top[2] + 1]
else next = parse(want.replace(/^v/, ''))
if (next.length !== 3) { console.error(`not a version: ${want}`); process.exit(1) }
for (const [name, v] of taken)
  if (cmp(next, v) <= 0) { console.error(`${next.join('.')} isn't newer than ${name} (${v.join('.')}): Claude Code only updates a plugin to a new version`); process.exit(1) }
console.log(next.join('.'))
EOF
}

set_version() {
  local v=$1 root=${2:-$ROOT}
  printf '%s\n' "$v" >"$root/VERSION"
  "$NODE" - "$v" "$root" <<'EOF'
const [v, root] = process.argv.slice(2)
const fs = require('node:fs')
const files = ['desktop/package.json', 'plugins/dominus/.claude-plugin/plugin.json', 'plugins/diagram-pane/.claude-plugin/plugin.json', 'plugins/antigravity/plugin.json']
for (const f of files) {
  const path = `${root}/${f}`
  const text = fs.readFileSync(path, 'utf8')
  const next = text.replace(/"version": "[^"]*"/, `"version": "${v}"`)
  if (next === text && !text.includes(`"version": "${v}"`)) throw new Error(`no version in ${f}`)
  fs.writeFileSync(path, next)
}
const lock = `${root}/desktop/package-lock.json`
const data = JSON.parse(fs.readFileSync(lock, 'utf8'))
data.version = v
data.packages[''].version = v
fs.writeFileSync(lock, `${JSON.stringify(data, null, 2)}\n`)
EOF
}
