import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { after, before, test } from 'node:test'
import { setTimeout as sleep } from 'node:timers/promises'
import { check, operationOf, operations } from './openapi.mjs'
import { world } from './world.mjs'

let w
let d
const called = new Set()

async function call(method, path, body, headers) {
  const res = await d.call(method, path, body, headers)
  const o = operationOf(method, path)
  if (o) called.add(`${o.method} ${o.path}`)
  assert.deepEqual(check(method, path, res), [], `${method} ${path} answered ${res.status}: ${JSON.stringify(res.body).slice(0, 300)}`)
  return res
}
const post = (path, body = {}) => call('POST', path, body)
const patch = (path, body) => call('PATCH', path, body)
const del = path => call('DELETE', path)
const snapshot = async () => (await call('GET', '/v1/snapshot')).body
async function until(what, fn, ms = 15000) {
  const end = Date.now() + ms
  for (;;) {
    const v = await fn()
    if (v) return v
    if (Date.now() > end) assert.fail(`timed out waiting for ${what}`)
    await sleep(100)
  }
}

before(async () => {
  w = await world()
  d = await w.dominusd()
})
after(async () => {
  await w?.close()
})

test('start a session: claude --bg with no prompt in the Default folder, on its branch, with New agent’s defaults', async () => {
  const folder = join(w.root, 'projects', 'api')
  await patch('/v1/settings', { 'general.folder': folder, 'newAgent.task.model': 'haiku', 'newAgent.task.branch': 'worktree' })
  try {
    const r = await call('POST', '/v1/sessions?wait=true', {})
    assert.equal(r.body.isOk, true, r.body.message)
    const bg = await w.waitCall(c => c.args[0] === '--session-id' && c.cwd === folder, 'claude --session-id')
    assert.ok(bg, 'claude --session-id was not run')
    assert.equal(bg.cwd, folder)
    assert.equal(bg.args.at(-2), '--settings', 'no prompt follows the options')
    assert.match(readFileSync(bg.args[bg.args.indexOf('--append-system-prompt-file') + 1], 'utf8'), /^Dominus, the user's agent hub, started this session\./)
    assert.deepEqual(bg.args.slice(bg.args.indexOf('--model'), bg.args.indexOf('--model') + 2), ['--model', 'haiku'])
    assert.ok(!bg.args.includes('--name'))
    await until('the new session', async () => (await snapshot()).agents.find(a => a.jobId === r.body.jobId))
    await patch('/v1/settings', { 'general.folder': '/no/such/folder' })
    const nowhere = await post('/v1/sessions')
    assert.equal(nowhere.status, 422)
    assert.equal(nowhere.body.errors[0].field, 'folder')
  } finally {
    await del('/v1/settings/general.folder')
    await del('/v1/settings/newAgent.task.model')
    await del('/v1/settings/newAgent.task.branch')
  }
})

test('every session operation in the spec was called', () => {
  assert.deepEqual(operations.map(o => `${o.method} ${o.path}`).filter(k => /\/v1\/sessions/.test(k) && !called.has(k)), [])
})
