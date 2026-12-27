import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import { existsSync, mkdirSync, readFileSync, readdirSync } from 'node:fs'
import { dirname, join, relative, resolve } from 'node:path'
import { test } from 'node:test'

import { BIN, CONF, REPO, sandbox } from '../harness.mjs'

const { unpack } = await import(join(CONF, 'release', 'cli.ts'))
const { appCommand, parseLatest } = await import(join(CONF, 'release', 'layout.ts'))
const RELEASE = readFileSync(join(REPO, 'scripts', 'release.sh'), 'utf8')
const BUILD = /^build\(\) \{\n[\s\S]*?^\}$/m.exec(RELEASE)?.[0] ?? ''
const PARTS = /for part in ([^;]+); do/.exec(BUILD)?.[1].split(' ') ?? []
const STUBS = `set -euo pipefail
say() { :; }
die() { echo "$*" >&2; exit 1; }
build_mcp_bundle() { mkdir -p "$1/dist" && : >"$1/dist/mcp.mjs"; }
fetch_node() { mkdir -p "$1/node/bin" && : >"$1/node/bin/node"; }
npm() {
  [[ $1 == pack ]] || return 0
  mkdir -p "$4/package/dist" && : >"$4/package/dist/main.js"
  tar -czf "$4/dominus-desktop-0.0.0.tgz" -C "$4" package && rm -r "$4/package"
}`

function source(box) {
  const src = join(box.root, 'src')
  for (const part of PARTS) /^[A-Z]|\./.test(part.replace('.claude-plugin', 'claude-plugin')) ? box.write(join(src, part), `${part}\n`) : mkdirSync(join(src, part), { recursive: true })
  mkdirSync(join(src, 'plugins', 'diagram-pane'), { recursive: true })
  box.write(join(src, 'desktop', 'build.mjs'), '')
  const electron = box.write(join(src, 'desktop', 'node_modules', 'electron', 'dist', 'electron'), '')
  assert.equal(spawnSync('chmod', ['755', electron]).status, 0)
  return src
}

test('the archive and latest.json release.sh writes are what dominus update reads, unpacks and starts', () => {
  const box = sandbox('release-archive')
  try {
    const dist = join(box.root, 'dist')
    const env = { ...box.env, ROOT: REPO, DIST: dist, SLUG: 'o/r', ARCH: 'linux-x64', NODE: process.execPath }
    const r = spawnSync('bash', ['-c', `${STUBS}\n${BUILD}\nbuild "$1" 1.2.3`, 'bash', source(box)], { env, encoding: 'utf8', timeout: 30_000 })
    assert.equal(r.status, 0, r.stderr)
    const latest = parseLatest(JSON.parse(readFileSync(join(dist, 'latest.json'), 'utf8')))
    assert.ok(latest, 'dominus update can’t read latest.json. Change build() in scripts/release.sh and parseLatest in backend/release/layout.ts together, and keep what installed versions read.')
    const tarball = join(dist, latest.url.split('/').at(-1) ?? '')
    assert.deepEqual(latest, { version: '1.2.3', url: 'https://github.com/o/r/releases/download/v1.2.3/dominus-1.2.3-linux-x64.tar.gz', sha256: createHash('sha256').update(readFileSync(tarball)).digest('hex') })
    const root = join(box.root, 'installed')
    assert.equal(unpack(tarball, root), '1.2.3')
    const dir = join(root, 'versions', '1.2.3')
    const { cmd, args } = appCommand(dir)
    for (const path of [cmd, join(args[0], 'dist', 'main.js'), join(dir, 'node', 'bin', 'node'), join(dir, 'backend', 'dist', 'mcp.mjs')]) assert.ok(existsSync(path), `${relative(dir, path)} isn’t in the archive`)
  } finally {
    box.cleanup()
  }
})

test('a release holds every folder its own code imports from, or dominusd would not start', () => {
  assert.ok(PARTS.includes('backend') && PARTS.length > 10, 'the parts build() copies were not found in scripts/release.sh')
  const missing = new Set()
  let seen = 0
  for (const part of ['backend', 'install', 'plugins/dominus', 'plugins/shared'])
    for (const f of readdirSync(join(REPO, part), { recursive: true, encoding: 'utf8' })) {
      if (!/\.(ts|mjs)$/.test(f) || /\.test\.ts$|(^|\/)(node_modules|dist|tests|fixtures)\//.test(f)) continue
      const path = join(REPO, part, f)
      for (const [, , spec] of readFileSync(path, 'utf8').matchAll(/(from|import\()\s*'(\.[^']+)'/g)) {
        seen++
        const top = relative(REPO, resolve(dirname(path), spec)).split('/')[0]
        if (!PARTS.includes(top)) missing.add(`${part}/${f} imports ${spec}`)
      }
    }
  assert.ok(seen > 500, `found only ${seen} imports`)
  assert.deepEqual([...missing], [], 'A release leaves this folder out: add it to the parts in build() in scripts/release.sh, or move the file.')
})

test('whatever stops or replaces dominusd knows it by the command its launcher runs', () => {
  const launcher = /exec "\$NODE" "\$DOMINUS_BACKEND\/([\w./-]+)"/.exec(readFileSync(join(BIN, 'dominusd'), 'utf8'))?.[1] ?? ''
  assert.ok(existsSync(join(CONF, launcher)), 'backend/bin/dominusd starts a file that isn’t there')
  const readers = {
    'backend/release/cli.ts': /const isDominusd = .*includes\('([^']+)'\)/,
    'backend/daemon/dominusd.ts': /readCmdline\(p\)\)\?\.includes\('([^']+)'\)/,
    'install/links.sh': /cmdline" 2>\/dev\/null \| grep -q '([^']+)'/,
    'scripts/release-test/passes.sh': /pgrep -f (\S+)/,
  }
  for (const [file, re] of Object.entries(readers)) {
    const looked = re.exec(readFileSync(join(REPO, file), 'utf8'))?.[1]?.replaceAll('\\.', '.')
    assert.equal(looked, launcher, `${file} looks for another command than backend/bin/dominusd runs, so an update would leave the old dominusd running.`)
  }
})
