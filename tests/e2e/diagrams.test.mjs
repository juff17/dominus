import assert from 'node:assert/strict'
import { existsSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { after, before, test } from 'node:test'
import { setTimeout as sleep } from 'node:timers/promises'
import { check, operationOf, operations } from './openapi.mjs'
import { world } from './world.mjs'

let w
let d
const called = new Set()

async function call(method, path, body) {
  const res = await d.call(method, path, body)
  const o = operationOf(method, path)
  if (o) called.add(`${o.method} ${o.path}`)
  assert.deepEqual(check(method, path, res), [], `${method} ${path} answered ${res.status}`)
  return res
}
const get = path => call('GET', path)
const patch = (path, body) => call('PATCH', path, body)
const del = path => call('DELETE', path)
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

test('listed and served as the image the pane drew', async () => {
  const list = (await get('/v1/agents/s-done/diagrams')).body.diagrams
  assert.deepEqual(list.map(x => x.title), ['Login flow'])
  assert.ok(list[0].id && list[0].id !== '0')
  const img = await get(`/v1/agents/s-done/diagrams/${encodeURIComponent(list[0].id)}/image`)
  assert.equal(img.type, 'image/png')
  assert.equal(img.raw.subarray(1, 4).toString(), 'PNG')
  assert.equal((await get('/v1/agents/s-done/diagrams/9/image')).status, 404)
  assert.equal(list[0].kind, 'mermaid')
  assert.deepEqual((await get(`/v1/agents/s-done/diagrams/${encodeURIComponent(list[0].id)}/source`)).body, { kind: 'mermaid', source: 'flowchart LR\n  A-->B' })
  assert.equal((await get('/v1/agents/s-done/diagrams/9/source')).status, 404)
  assert.deepEqual((await get('/v1/agents/s-work/diagrams')).body.diagrams, [])
  const panes = join(w.box.env.XDG_CACHE_HOME, 'claude-diagram-pane', 'panes')
  const elsewhere = join(w.box.home, 'secret.png')
  writeFileSync(elsewhere, readFileSync(join(panes, '..', 'login.png')))
  const was = readFileSync(join(panes, 'job-job-done.json'), 'utf8')
  writeFileSync(join(panes, 'job-job-done.json'), JSON.stringify({ diagrams: [{ title: 'Sly', file: elsewhere, width: 1, height: 1 }] }))
  try {
    assert.equal((await get('/v1/agents/s-done/diagrams/secret/image')).status, 404)
    assert.equal((await get('/v1/agents/s-done/diagrams/secret/source')).status, 404)
  } finally {
    writeFileSync(join(panes, 'job-job-done.json'), was)
  }
  assert.equal((await del(`/v1/agents/s-done/diagrams/${encodeURIComponent(list[0].id)}`)).status, 204)
  assert.deepEqual((await get('/v1/agents/s-done/diagrams')).body.diagrams, [])
  assert.ok(existsSync(join(panes, '..', 'login.png')))
  assert.equal((await del(`/v1/agents/s-done/diagrams/${encodeURIComponent(list[0].id)}`)).status, 404)
  writeFileSync(join(panes, 'job-job-done.json'), was)
  assert.deepEqual((await get('/v1/agents/s-done/diagrams')).body.diagrams, [], 'the mod listing it again doesn’t bring it back')
})

test('those of a closed session are kept, unless Settings removes them', async () => {
  const cache = join(w.box.env.XDG_CACHE_HOME, 'claude-diagram-pane')
  const file = join(cache, '1700000000000-ab12.png')
  writeFileSync(file, readFileSync(join(cache, 'login.png')))
  const ended = join(cache, 'panes', 'ended-s-past.json')
  writeFileSync(ended, JSON.stringify({ session: 's-past', diagrams: [{ id: '1700000000000-ab12', title: 'Retry / flow', file, width: 1, height: 1, kind: 'mermaid', source: 'flowchart LR\n  A-->B' }], closes: 1 }))
  const closed = async () => (await get('/v1/diagrams')).body.sessions.find(s => s.id === 's-past')
  await until('dominusd to keep it', closed)
  assert.ok(!existsSync(ended))
  rmSync(file)
  const s = await closed()
  assert.deepEqual([s.title, s.isOpen, s.isInHistory], ['login-retry', false, true])
  const [d] = s.diagrams
  assert.ok(d.path.endsWith('/agent-hub/diagrams/s-past/retry-flow-1700000000000-ab12.png'), d.path)
  assert.equal((await get(`/v1/agents/s-past/diagrams/${d.id}/image`)).type, 'image/png')
  assert.equal((await get(`/v1/agents/s-past/diagrams/${d.id}/source`)).body.kind, 'mermaid')
  await patch('/v1/settings', { 'diagrams.removeOnClose': true })
  assert.equal(await closed(), undefined)
  await patch('/v1/settings', { 'diagrams.removeOnClose': false })
  assert.equal((await closed()).diagrams.length, 1)
  assert.equal((await del(`/v1/agents/s-past/diagrams/${d.id}`)).status, 204)
  assert.equal(await closed(), undefined)
  assert.ok(!existsSync(d.path))
})

test('every diagram operation in the spec was called', () => {
  assert.deepEqual(operations.map(o => `${o.method} ${o.path}`).filter(k => /\/diagrams/.test(k) && !called.has(k)), [])
})
