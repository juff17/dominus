import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { chmodSync, cpSync, existsSync, readFileSync, readdirSync, rmSync, symlinkSync, utimesSync } from 'node:fs'
import { join } from 'node:path'
import { test } from 'node:test'

import { CONF, REPO, sandbox } from '../harness.mjs'

const ESBUILD = join(REPO, 'desktop', 'node_modules', 'esbuild')
const PING = '{"jsonrpc":"2.0","id":1,"method":"ping"}\n'
const FROM_SOURCE = { jsonrpc: '2.0', id: 1, result: {} }
const FROM_BUNDLE = { jsonrpc: '2.0', id: 1, result: { from: 'bundle' } }

function checkout(t, name) {
  const box = sandbox(name)
  t.after(() => box.cleanup())
  const backend = join(box.root, 'repo', 'backend')
  for (const part of ['bin', 'core', 'mcp', 'settings', 'services/approvals/babysit-kinds.ts', 'services/logs', 'services/workspace/todos/api.ts', 'services/workspace/todos/words.ts', 'server/endpoint.ts', 'agents/coders']) cpSync(join(CONF, part), join(backend, part), { recursive: true })
  symlinkSync(join(REPO, 'node_modules'), join(box.root, 'repo', 'node_modules'))
  const calls = join(box.root, 'esbuild-calls')
  const logs = join(box.root, 'logs')
  return {
    box,
    backend,
    bundle: join(backend, 'dist', 'mcp.mjs'),
    builds: () => (existsSync(calls) ? readFileSync(calls, 'utf8').trim().split('\n').length : 0),
    log: name => readFileSync(join(logs, `${name}.log`), 'utf8'),
    esbuild(body) {
      chmodSync(box.write('repo/desktop/node_modules/esbuild/bin/esbuild', `#!/bin/sh\necho call >>'${calls}'\n${body}\n`), 0o755)
    },
    run(input = PING) {
      const r = spawnSync(join(backend, 'bin', 'dominus-mcp'), [], { input, encoding: 'utf8', env: { ...box.env, AGENT_HUB_LOG_DIR: logs } })
      assert.equal(r.status, 0, r.stderr)
      return JSON.parse(r.stdout)
    },
  }
}

const WRITES = `echo noise
for a; do case $a in --outfile=*) echo 'console.log(${JSON.stringify(JSON.stringify(FROM_BUNDLE))})' >"\${a#--outfile=}" ;; esac; done`

test('the MCP server is bundled once, and again only after its source changes', t => {
  const c = checkout(t, 'mcp-bundle')
  c.esbuild(WRITES)
  assert.deepEqual(c.run(), FROM_BUNDLE)
  assert.deepEqual(c.run(), FROM_BUNDLE)
  assert.equal(c.builds(), 1)
  const soon = new Date(Date.now() + 60_000)
  utimesSync(join(c.backend, 'mcp', 'server.test.ts'), soon, soon)
  c.run()
  assert.equal(c.builds(), 1, 'a test file is not in the bundle')
  const now = new Date()
  utimesSync(join(c.backend, 'services', 'logs', 'say.ts'), now, now)
  assert.deepEqual(c.run(), FROM_BUNDLE)
  assert.equal(c.builds(), 2)
  assert.deepEqual(readdirSync(join(c.backend, 'dist')), ['mcp.mjs'])
})

test('a source edited while the bundle is built counts as newer than it', t => {
  const c = checkout(t, 'mcp-bundle-race')
  c.esbuild(`touch '${join(c.backend, 'mcp', 'tools.ts')}'\n${WRITES}`)
  assert.deepEqual(c.run(), FROM_SOURCE)
  c.esbuild(WRITES)
  assert.deepEqual(c.run(), FROM_BUNDLE)
})

test('a failed build runs the source, never an old bundle, and keeps stdout to JSON-RPC', t => {
  const c = checkout(t, 'mcp-bundle-fails')
  c.esbuild(WRITES)
  assert.deepEqual(c.run(), FROM_BUNDLE)
  c.esbuild('echo noise; echo broken >&2; exit 1')
  const now = new Date()
  utimesSync(join(c.backend, 'mcp', 'tools.ts'), now, now)
  assert.deepEqual(c.run(), FROM_SOURCE)
  assert.match(c.log('mcp'), /WARN mcp: bundle not built \{.*broken/)
})

test('without esbuild the source runs', t => {
  const c = checkout(t, 'mcp-bundle-none')
  assert.deepEqual(c.run(), FROM_SOURCE)
  assert.equal(existsSync(c.bundle), false)
})

test('the real bundle answers as the source does, and finds bin/ where the source does', { skip: !existsSync(ESBUILD) && 'desktop/node_modules missing' }, t => {
  const c = checkout(t, 'mcp-bundle-real')
  const ask = '{"jsonrpc":"2.0","id":1,"method":"tools/list"}\n'
  const source = c.run(ask)
  assert.equal(existsSync(c.bundle), false)
  c.box.write('repo/desktop/node_modules/.keep', '')
  symlinkSync(ESBUILD, join(c.box.root, 'repo', 'desktop', 'node_modules', 'esbuild'))
  assert.deepEqual(c.run(ask), source)
  assert.equal(existsSync(c.bundle), true)
  rmSync(join(c.backend, 'bin', 'dominusd'))
  c.run('{"jsonrpc":"2.0","id":1,"method":"tools/call","params":{"name":"list_monitors"}}\n')
  assert.ok(c.log('client').includes(`"path":"${join(c.backend, 'bin', 'dominusd')}"`), c.log('client'))
})
