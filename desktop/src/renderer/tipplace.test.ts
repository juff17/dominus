import assert from 'node:assert/strict'
import { test } from 'node:test'
import { placeTip } from './tipplace.ts'

const ROOM = { width: 1000, height: 600 }
const TIP = { width: 100, height: 26 }

test('a tip sits centered under what it names', () => {
  assert.deepEqual(placeTip({ left: 200, top: 100, width: 40, height: 28 }, 205, TIP, ROOM), { left: 170, top: 134 })
})

test('a tip for something wide follows the pointer, and is centered for the keyboard', () => {
  const row = { left: 100, top: 100, width: 800, height: 30 }
  assert.equal(placeTip(row, 300, TIP, ROOM).left, 250)
  assert.equal(placeTip(row, null, TIP, ROOM).left, 450)
})

test('a tip stays inside the window, and goes above when there is no room below', () => {
  assert.equal(placeTip({ left: 0, top: 100, width: 20, height: 20 }, 5, TIP, ROOM).left, 8)
  assert.equal(placeTip({ left: 980, top: 100, width: 20, height: 20 }, 990, TIP, ROOM).left, 892)
  assert.equal(placeTip({ left: 200, top: 570, width: 40, height: 20 }, 210, TIP, ROOM).top, 538)
})

test('a tip for something as tall as the window still shows whole', () => {
  assert.equal(placeTip({ left: 200, top: 0, width: 40, height: 600 }, 210, TIP, ROOM).top, 566)
})
