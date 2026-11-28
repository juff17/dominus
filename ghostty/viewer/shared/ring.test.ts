import assert from 'node:assert/strict'
import { test } from 'node:test'

import { around } from './ring.ts'

test('around steps either way and wraps', () => {
  const ring = ['a', 'b', 'c']
  assert.deepEqual([around(ring, 'a', 1), around(ring, 'c', 1), around(ring, 'a', -1), around(ring, 'b', 2)], ['b', 'a', 'c', 'a'])
})

test('a value not in the ring steps to its first forward, its last back', () => {
  const ring = ['a', 'b', 'c']
  assert.deepEqual([around(ring, 'z', 1), around(ring, 'z', -1)], ['a', 'c'])
  assert.equal(around([null, 'x'], null, 1), 'x')
})
