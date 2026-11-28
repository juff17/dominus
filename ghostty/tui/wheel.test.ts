import assert from 'node:assert/strict'
import { test } from 'node:test'

import { wheelOf, wheelStep } from './wheel.ts'

test('the wheel: up, down, left and right, with or without modifiers', () => {
  assert.equal(wheelOf(64), 'up')
  assert.equal(wheelOf(65), 'down')
  assert.equal(wheelOf(66), 'left')
  assert.equal(wheelOf(67), 'right')
  // Shift, Alt and Ctrl held.
  assert.equal(wheelOf(64 | 4), 'up')
  assert.equal(wheelOf(65 | 16), 'down')
  assert.equal(wheelOf(67 | 8), 'right')
})

test('anything but the wheel is null', () => {
  for (const button of [0, 1, 2, 3, 32, 35, 128, 129]) assert.equal(wheelOf(button), null, String(button))
})

test('a sideways swipe moves nothing up or down', () => {
  assert.deepEqual([64, 65, 66, 67, 0].map(wheelStep), [-1, 1, 0, 0, 0])
})
