import assert from 'node:assert/strict'
import { test } from 'node:test'

import { count, list, text, time } from './coerce.ts'

test('list, time and text read the wrong type as empty', () => {
  assert.deepEqual([list([1]), list({}), list(null)], [[1], [], []])
  assert.equal(time('2026-11-27T00:00:00Z'), Date.UTC(2026, 10, 27))
  assert.deepEqual([time('soon'), time(5), time(undefined)], [0, 0, 0])
  assert.deepEqual([text('a'), text(42), text(null), text({})], ['a', '42', '', ''])
})

test('a count is a whole number, and 0 when it is none or too long to be one', () => {
  assert.deepEqual([count('12'), count('3 (2m ago)'), count('x'), count('9'.repeat(400))], [12, 3, 0, 0])
})
