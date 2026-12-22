import assert from 'node:assert/strict'
import { mkdirSync, readFileSync, realpathSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { after, before, test } from 'node:test'
import { check, operationOf, operations } from './openapi.mjs'
import { world } from './world.mjs'

let w
let d
let config
const called = new Set()

async function call(method, path, body) {
  const res = await d.call(method, path, body)
  const o = operationOf(method, path)
  if (o) called.add(`${o.method} ${o.path}`)
  assert.deepEqual(check(method, path, res), [], `${method} ${path} answered ${res.status}: ${JSON.stringify(res.body).slice(0, 300)}`)
  return res
}
const untrusted = async () => (await call('GET', '/v1/snapshot')).body.untrusted
const started = () => w.calls('claude-calls').filter(c => c.args[0] === '--session-id')
const ask = (folder, prompt, more = {}) => call('POST', '/v1/agents?wait=true', { folder, prompt, inWorktree: false, isSandboxed: false, ...more })
function repo(name) {
  const dir = join(w.root, 'projects', name)
  mkdirSync(join(dir, '.git'), { recursive: true })
  return realpathSync(dir)
}
const needsTrust = (...dirs) => writeFileSync(join(w.root, 'needs-trust.json'), JSON.stringify(dirs))
const isTrusted = dir => JSON.parse(readFileSync(config, 'utf8')).projects?.[dir]?.hasTrustDialogAccepted === true

before(async () => {
  w = await world()
  d = await w.dominusd()
  config = join(w.env.CLAUDE_CONFIG_DIR, '.claude.json')
  writeFileSync(config, '{"theme":"dark"}')
})
after(async () => {
  await w?.close()
})

test('an agent refused in an untrusted repo waits in the snapshot, and Trust starts it', async () => {
  const dir = repo('fresh')
  needsTrust(dir)
  const r = await ask(dir, 'look around')
  assert.equal(r.body.isOk, false)
  assert.match(r.body.message, /^Claude doesn’t trust .*fresh yet\. Trust it on the Board to start /)
  const [held] = await untrusted()
  assert.equal(held.folder, dir)
  assert.equal(held.starts.length, 1)
  const t = await call('POST', `/v1/untrusted/${held.id}/trust?wait=true`)
  assert.equal(t.body.isOk, true, t.body.message)
  assert.ok(isTrusted(dir))
  assert.equal(JSON.parse(readFileSync(config, 'utf8')).theme, 'dark')
  assert.deepEqual(await untrusted(), [])
  await w.waitCall(c => c.args[0] === '--session-id' && c.cwd === dir, 'trusted start')
  assert.equal(started().filter(c => c.cwd === dir).length, 1)
  const again = await call('POST', `/v1/untrusted/${held.id}/trust?wait=true`)
  assert.equal(again.body.isOk, false)
})

test('New agent trusts the folder and starts in one call', async () => {
  const dir = repo('fresh-two')
  needsTrust(dir)
  const r = await ask(dir, 'look around again', { trustFolder: true })
  assert.equal(r.body.isOk, true, r.body.message)
  assert.ok(isTrusted(dir))
  assert.deepEqual(await untrusted(), [])
})

test('Dismiss drops the start and leaves the repo untrusted', async () => {
  const dir = repo('fresh-three')
  needsTrust(dir)
  await ask(dir, 'never mind')
  const [held] = await untrusted()
  assert.equal((await call('POST', `/v1/untrusted/${held.id}/dismiss`)).status, 204)
  assert.deepEqual(await untrusted(), [])
  assert.ok(!isTrusted(dir))
  assert.equal((await call('POST', `/v1/untrusted/${held.id}/dismiss`)).status, 404)
})

test('every untrusted operation in the spec was called', () => {
  assert.deepEqual(operations.map(o => `${o.method} ${o.path}`).filter(k => /\/v1\/untrusted/.test(k) && !called.has(k)), [])
})
