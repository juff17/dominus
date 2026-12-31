import assert from 'node:assert/strict'
import { readFileSync, readdirSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { after, before, test } from 'node:test'
import { check } from './openapi.mjs'
import { world } from './world.mjs'

let w
let d
let file

async function call(method, path, body) {
  const res = await d.call(method, path, body)
  assert.deepEqual(check(method, path, res), [], `${method} ${path} answered ${res.status}: ${JSON.stringify(res.body).slice(0, 300)}`)
  return res
}

before(async () => {
  w = await world()
  d = await w.dominusd()
  file = join(dirname(w.env.AGENT_HUB_SETTINGS), 'hub.json')
})
after(async () => {
  await w?.close()
})

const mine = {
  version: 1,
  widgets: [
    { id: 'approvals', type: 'approvals', wide: { x: 0, y: 0, w: 5, h: 8 }, narrow: { x: 0, y: 0, w: 5, h: 8 } },
    { id: 'prs-2', type: 'prs', option: 'mine', wide: { x: 5, y: 0, w: 6, h: 9 } },
    { id: 'later', type: 'weather', option: 'oslo', wide: { x: 12, y: 0, w: 4, h: 4 } },
  ],
}

test('with no saved layout the Hub reads the starting one', async () => {
  const r = await call('GET', '/v1/hub')
  assert.equal(r.status, 200)
  assert.equal(r.body.isDefault, true)
  assert.ok(r.body.widgets.some(x => x.type === 'approvals'))
  assert.ok(r.body.widgets.every(x => x.narrow))
})

test('a saved layout reads back, and a kind this release doesn’t know survives the save', async () => {
  const put = await call('PUT', '/v1/hub', mine)
  assert.equal(put.status, 200)
  const r = await call('GET', '/v1/hub')
  assert.equal(r.body.isDefault, false)
  assert.deepEqual(
    r.body.widgets.map(x => [x.id, x.type, x.option ?? null]),
    [
      ['approvals', 'approvals', null],
      ['prs-2', 'prs', 'mine'],
      ['later', 'weather', 'oslo'],
    ],
  )
  assert.ok(r.body.widgets.find(x => x.id === 'prs-2').narrow, 'a missing narrow position is worked out')
})

test('a layout that breaks a rule gets 422 and the saved one stays', async () => {
  await call('PUT', '/v1/hub', mine)
  const bad = { version: 1, widgets: [{ id: 'a', type: 'approvals', wide: { x: 0, y: 0, w: 1, h: 1 } }] }
  const r = await call('PUT', '/v1/hub', bad)
  assert.equal(r.status, 422)
  const after = await call('GET', '/v1/hub')
  assert.equal(after.body.widgets.length, 3)
})

test('a layout this version can’t read gives the starting one and is kept aside, and reset removes it', async () => {
  const newer = { version: 99, widgets: 'all' }
  await w.save('agent-hub/hub.json', newer)
  const r = await call('GET', '/v1/hub')
  assert.equal(r.body.isDefault, true)
  assert.equal(r.body.isUnreadable, true)
  await call('PUT', '/v1/hub', mine)
  const kept = readdirSync(dirname(file)).filter(f => f.startsWith('hub.json.broken-'))
  assert.deepEqual(kept.map(f => JSON.parse(readFileSync(join(dirname(file), f), 'utf8'))), [newer])
  assert.equal((await call('GET', '/v1/hub')).body.isUnreadable, false)
  const del = await call('DELETE', '/v1/hub')
  assert.equal(del.status, 204)
  assert.equal(await w.saved('hub.json'), undefined)
  assert.equal((await call('GET', '/v1/hub')).body.isDefault, true)
})
