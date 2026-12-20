import assert from 'node:assert/strict'
import { test } from 'node:test'

import { fuzz } from '../fuzz/guard.mjs'

test('a short fuzz finds no command that reads the hub’s token or writes settings past the approval guard', async () => {
  const { n, found } = await fuzz({ seed: 20261220, cases: 600 })
  assert.equal(n, 600)
  assert.deepEqual(found, [], 'The approval guard let these through. Run node tests/fuzz/guard.mjs --seed=20261220 to see them, and close the gap in plugins/dominus/lib/ts.')
})
