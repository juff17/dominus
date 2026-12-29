import assert from 'node:assert/strict'
import { test } from 'node:test'
import { tabStep } from './tabstep.ts'

test('arrow keys step through the tabs and go round at the ends', () => {
  assert.deepEqual([tabStep('ArrowRight', 0, 3), tabStep('ArrowRight', 2, 3)], [1, 0])
  assert.deepEqual([tabStep('ArrowLeft', 2, 3), tabStep('ArrowLeft', 0, 3)], [1, 2])
})

test('Home and End go to the first and last tab', () => {
  assert.deepEqual([tabStep('Home', 2, 3), tabStep('End', 0, 3)], [0, 2])
})

test('other keys, and a bar with no tab to go to, move nothing', () => {
  assert.deepEqual([tabStep('Enter', 0, 3), tabStep('ArrowDown', 0, 3), tabStep('ArrowRight', -1, 0)], [null, null, null])
})
