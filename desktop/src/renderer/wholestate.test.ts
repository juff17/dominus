import assert from 'node:assert/strict'
import { test } from 'node:test'
import { wholeState } from './wholestate.ts'

test('the whole state is asked for a few times, and giving up says the last status', async () => {
  const statuses = [0, 0, 500, 503, 502, 200]
  const gaveUp: number[] = []
  let asked = 0
  const world = { ask: async () => ({ status: statuses[asked++], type: '', body: { seq: 1 } }), againMs: 0, gaveUp: (status: number) => void gaveUp.push(status) }
  assert.equal(await wholeState(world), null)
  assert.deepEqual([asked, gaveUp], [5, [502]])
  assert.deepEqual(await wholeState(world), { seq: 1 })
  assert.deepEqual(gaveUp, [502], 'an answer says nothing')
})
