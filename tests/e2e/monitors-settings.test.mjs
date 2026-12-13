import assert from 'node:assert/strict'
import { after, before, test } from 'node:test'
import { check } from './openapi.mjs'
import { world } from './world.mjs'

let w
let d

before(async () => {
  w = await world()
  d = await w.dominusd()
})
after(async () => {
  await w?.close()
})

test('settings: PR monitors on with no names to start them for stay off, with a warning', async () => {
  const r = await d.call('PATCH', '/v1/settings', { 'monitors.autoStart': true, 'monitors.autoStartAuthors': [] })
  assert.deepEqual(check('PATCH', '/v1/settings', r), [])
  assert.equal(r.status, 200)
  assert.match(r.body.warning, /No names left under Opened by/)
  const rows = r.body.sections.flatMap(s => s.rows)
  assert.equal(rows.find(x => x.key === 'monitors.autoStart').value, false)
  assert.equal(rows.find(x => x.key === 'monitors.autoStartAuthors').when, 'monitors.autoStart')
})
