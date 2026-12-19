import assert from 'node:assert/strict'
import { test } from 'node:test'
import { BOARD_GAP_MS, isBoardDue } from './board-due.ts'

const NOW = 1_000_000

test('a board read a while ago is due when it opens', () => {
  assert.equal(isBoardDue(NOW, NOW - BOARD_GAP_MS, 0), true)
})

test('a board read or asked for moments ago is not due again', () => {
  assert.equal(isBoardDue(NOW, NOW - 1000, 0), false)
  assert.equal(isBoardDue(NOW, 0, NOW - 1000), false)
})

test('a board never read is due', () => {
  assert.equal(isBoardDue(NOW, 0, 0), true)
})

test('a read time far ahead of this clock does not stop the refresh', () => {
  assert.equal(isBoardDue(NOW, NOW + 10 * BOARD_GAP_MS, 0), true)
})
