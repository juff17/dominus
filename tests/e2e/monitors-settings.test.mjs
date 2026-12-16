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

test('automations: the starting rules, one changed, and a settings reset that leaves them alone', async () => {
  const list = await d.call('GET', '/v1/automations')
  assert.deepEqual(check('GET', '/v1/automations', list), [])
  const flaky = list.body.rules.filter(r => r.app === 'github' && r.event === 'flaky')
  assert.deepEqual(flaky.map(r => [r.which, r.gate]), [['pr', 'ask'], ['pipeline', 'auto']])
  const changed = await d.call('PUT', '/v1/automations/github/flaky', { rules: flaky.map(r => ({ ...r, gate: 'ask' })) })
  assert.deepEqual(check('PUT', '/v1/automations/{app}/{event}', changed), [])
  const reset = await d.call('DELETE', '/v1/settings')
  assert.equal(reset.status, 200)
  const after = (await d.call('GET', '/v1/automations')).body.rules.filter(r => r.app === 'github' && r.event === 'flaky')
  assert.deepEqual(after.map(r => r.gate), ['ask', 'ask'])
})
