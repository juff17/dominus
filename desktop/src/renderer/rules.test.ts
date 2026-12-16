import assert from 'node:assert/strict'
import { test } from 'node:test'
import { moveRule } from './rules.ts'

test('moving a rule swaps it with its neighbour, and stops at the ends', () => {
  assert.deepEqual(moveRule(['a', 'b'], 1, -1), ['b', 'a'])
  assert.deepEqual(moveRule(['a', 'b'], 0, -1), ['a', 'b'])
  assert.deepEqual(moveRule(['a', 'b'], 1, 1), ['a', 'b'])
})
