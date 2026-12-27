import assert from 'node:assert/strict'
import { test } from 'node:test'

import { stays } from '../stays.ts'

test('a check that holds to the end passes, looked at more than once', async () => {
  let looks = 0
  await stays('it holds', () => ++looks, 60)
  assert.ok(looks > 1, `${looks} looks`)
})

test('a check that breaks for a moment fails, even if it is true again at the end', async () => {
  let looks = 0
  await assert.rejects(stays('no second call', async () => ++looks !== 2, 200), /it did not stay so: no second call/)
  assert.equal(looks, 2)
})
