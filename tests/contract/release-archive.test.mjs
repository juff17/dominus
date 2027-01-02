import assert from 'node:assert/strict'
import { spawn, spawnSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import { chmodSync, existsSync, mkdirSync, readFileSync, readdirSync, readlinkSync, symlinkSync } from 'node:fs'
import { createServer } from 'node:https'
import { basename, dirname, join, relative, resolve } from 'node:path'
import { test } from 'node:test'

import { needs } from '../fixtures/shell/lib.mjs'
import { BIN, CONF, REPO, listening, sandbox } from '../harness.mjs'

const { appCommand, parseLatest } = await import(join(CONF, 'release', 'layout.ts'))
const RELEASE = readFileSync(join(REPO, 'scripts', 'release-build.sh'), 'utf8')
const BUILD = /^build\(\) \{\n[\s\S]*?^\}$/m.exec(RELEASE)?.[0] ?? ''
const PARTS = /for part in ([^;]+); do/.exec(BUILD)?.[1].split(' ') ?? []
const STUBS = `set -euo pipefail
say() { :; }
die() { echo "$*" >&2; exit 1; }
build_mcp_bundle() { mkdir -p "$1/dist" && : >"$1/dist/mcp.mjs"; }
fetch_node() { mkdir -p "$1/node/bin" && : >"$1/node/bin/node"; }
npm() { [[ $1 != pack ]] || command npm "$@"; }`
const script = (box, path, text) => chmodSync(box.write(path, `#!/bin/sh\n${text}\n`), 0o755)

function source(box) {
  const src = join(box.root, 'src')
  for (const part of PARTS) /^(VERSION|LICENSE)$|\.(md|json|sh|example)$/.test(part) ? box.write(join(src, part), `${part}\n`) : mkdirSync(join(src, part), { recursive: true })
  for (const dir of ['diagram-pane', 'antigravity', 'dominus/skills', 'dominus/references']) mkdirSync(join(src, 'plugins', dir), { recursive: true })
  script(box, join(src, 'install.sh'), 'echo "set up $0"')
  box.write(join(src, 'desktop', 'package.json'), readFileSync(join(REPO, 'desktop', 'package.json'), 'utf8'))
  box.write(join(src, 'desktop', 'build.mjs'), "import { mkdirSync, writeFileSync } from 'node:fs'\nmkdirSync('dist')\nfor (const f of ['main.js', 'preload.js']) writeFileSync(`dist/${f}`, '')\n")
  script(box, join(src, 'desktop', 'node_modules', 'electron', 'dist', 'electron'), 'exit 0')
  return src
}

async function released(t) {
  const box = sandbox('release-archive')
  t.after(() => box.cleanup())
  const dist = join(box.root, 'dist')
  const env = { ...box.env, PATH: `${dirname(process.execPath)}:${box.env.PATH}`, ROOT: REPO, DIST: dist, SLUG: 'o/r', ARCH: 'linux-x64', NODE: process.execPath }
  const r = spawnSync('bash', ['-c', `${STUBS}\n${BUILD}\nbuild "$1" 1.2.3`, 'bash', source(box)], { env, encoding: 'utf8', timeout: 60_000 })
  assert.equal(r.status, 0, r.stderr)
  const latest = JSON.parse(readFileSync(join(dist, 'latest.json'), 'utf8'))
  const [key, cert] = ['key.pem', 'cert.pem'].map(f => join(box.root, f))
  const made = spawnSync('openssl', ['req', '-x509', '-newkey', 'rsa:2048', '-nodes', '-days', '2', '-subj', '/CN=localhost', '-addext', 'subjectAltName=DNS:localhost', '-keyout', key, '-out', cert], { encoding: 'utf8' })
  assert.equal(made.status, 0, made.stderr)
  const site = { sum: latest.sha256 }
  const server = createServer({ key: readFileSync(key), cert: readFileSync(cert) }, (req, res) => {
    const name = basename(req.url ?? '')
    if (name === 'latest.json') res.end(JSON.stringify({ ...latest, url: `${at}/${basename(latest.url)}`, sha256: site.sum }, null, 2))
    else if (name === basename(latest.url)) res.end(readFileSync(join(dist, name)))
    else res.writeHead(404).end()
  })
  t.after(() => server.close())
  await listening(server, 0)
  const at = `https://localhost:${/** @type {import('node:net').AddressInfo} */ (server.address()).port}`
  script(box, 'bin/claude', 'exit 0')
  const root = join(box.root, 'installed')
  const started = { ...env, PATH: `${join(box.root, 'bin')}:${env.PATH}`, DOMINUS_HOME: root, DOMINUS_LATEST_URL: `${at}/latest.json`, NODE_EXTRA_CA_CERTS: cert, CURL_CA_BUNDLE: cert, AGENT_HUB_CLAUDE: join(box.root, 'bin', 'claude'), AGENT_HUB_LOG_DIR: join(box.root, 'logs') }
  const run = (cmd, ...args) =>
    new Promise(resolve => {
      const child = spawn(cmd, args, { env: started, timeout: 60_000, stdio: ['ignore', 'pipe', 'pipe'], detached: true })
      let said = ''
      for (const s of [child.stdout, child.stderr]) s.on('data', d => (said += d))
      child.on('close', status => resolve({ status, said }))
    })
  return { box, dist, latest, root, site, run }
}

function holdsAll(dir) {
  const { cmd, args } = appCommand(dir)
  const { main } = JSON.parse(readFileSync(join(args[0], 'package.json'), 'utf8'))
  for (const path of [cmd, join(args[0], main), join(args[0], dirname(main), 'preload.js'), join(dir, 'node', 'bin', 'node'), join(dir, 'backend', 'dist', 'mcp.mjs')]) assert.ok(existsSync(path), `${relative(dir, path)} isn’t in the archive`)
}

const skip = needs('openssl', 'curl')

test('dominus update installs the archive release-build.sh builds, and changes nothing when the checksum is wrong', { skip }, async t => {
  const { box, dist, latest, root, site, run } = await released(t)
  const tarball = join(dist, basename(latest.url))
  const why = 'dominus update can’t read latest.json. Change build() in scripts/release-build.sh and parseLatest in backend/release/layout.ts together, and keep what installed versions read.'
  assert.deepEqual(parseLatest(latest), { version: '1.2.3', url: 'https://github.com/o/r/releases/download/v1.2.3/dominus-1.2.3-linux-x64.tar.gz', sha256: createHash('sha256').update(readFileSync(tarball)).digest('hex') }, why)
  box.write(join(root, 'versions', '1.0.0', 'VERSION'), '1.0.0\n')
  symlinkSync('versions/1.0.0', join(root, 'current'))
  const update = () => run(process.execPath, join(CONF, 'release', 'cli.ts'), 'update')
  site.sum = 'f'.repeat(64)
  const refused = await update()
  assert.equal(refused.status, 1, refused.said)
  assert.match(refused.said, /nothing was changed/)
  assert.equal(readlinkSync(join(root, 'current')), 'versions/1.0.0')
  assert.deepEqual(readdirSync(join(root, 'versions')), ['1.0.0'])
  site.sum = latest.sha256
  const updated = await update()
  assert.equal(updated.status, 0, updated.said)
  assert.equal(readlinkSync(join(root, 'current')), 'versions/1.2.3')
  holdsAll(join(root, 'versions', '1.2.3'))
})

test('the one-line installer reads the same latest.json and archive, and refuses a wrong checksum', { skip }, async t => {
  const { latest, root, site, run } = await released(t)
  const install = () => run('bash', join(REPO, 'install', 'get.sh'), '--yes')
  site.sum = 'f'.repeat(64)
  const refused = await install()
  assert.equal(refused.status, 1, refused.said)
  assert.match(refused.said, /nothing was installed/)
  assert.deepEqual(readdirSync(join(root, 'versions')), [])
  site.sum = latest.sha256
  const done = await install()
  assert.equal(done.status, 0, done.said)
  assert.match(done.said, /set up .*versions\/1\.2\.3\/install\.sh/)
  holdsAll(join(root, 'versions', '1.2.3'))
})

test('a release holds every folder its own code imports from, or dominusd would not start', () => {
  assert.ok(PARTS.includes('backend') && PARTS.length > 10, 'the parts build() copies were not found in scripts/release-build.sh')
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
  assert.deepEqual([...missing], [], 'A release leaves this folder out: add it to the parts in build() in scripts/release-build.sh, or move the file.')
})

test('whatever stops or replaces dominusd knows it by the command its launcher runs', () => {
  const launcher = /exec "\$NODE" "\$DOMINUS_BACKEND\/([\w./-]+)"/.exec(readFileSync(join(BIN, 'dominusd'), 'utf8'))?.[1] ?? ''
  assert.ok(existsSync(join(CONF, launcher)), 'backend/bin/dominusd starts a file that isn’t there')
  const readers = {
    'backend/release/dominusd.ts': /const isDominusd = .*includes\('([^']+)'\)/,
    'backend/daemon/before.ts': /readCmdline\(p\)\)\?\.includes\('([^']+)'\)/,
    'install/links.sh': /cmdline" 2>\/dev\/null \| grep -q '([^']+)'/,
    'scripts/release-test/passes.sh': /pgrep -f (\S+)/,
  }
  for (const [file, re] of Object.entries(readers)) {
    const looked = re.exec(readFileSync(join(REPO, file), 'utf8'))?.[1]?.replaceAll('\\.', '.')
    assert.equal(looked, launcher, `${file} looks for another command than backend/bin/dominusd runs, so an update would leave the old dominusd running.`)
  }
})
