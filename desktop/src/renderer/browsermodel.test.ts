import assert from 'node:assert/strict'
import { test } from 'node:test'

import { MIN_WIDTH, pagePoint, queued, sizeFor } from './browsermodel.ts'

test('the page takes the panel’s shape, at least a desktop wide, and frames take its screen pixels', () => {
  assert.deepEqual(sizeFor(1200, 800, 2400, 1600), { width: 1200, height: 800, pixelWidth: 2400, pixelHeight: 1600 })
  assert.deepEqual(sizeFor(512, 400, 640, 500), { width: MIN_WIDTH, height: 800, pixelWidth: 640, pixelHeight: 500 })
  assert.equal(sizeFor(0, 400, 0, 400), null)
})

test('a click maps to the page, and one past it is dropped', () => {
  const box = { width: 512, height: 500 }
  const page = { width: 1024, height: 800 }
  assert.deepEqual(pagePoint(256, 200, box, page), { x: 512, y: 400 })
  assert.equal(pagePoint(10, 450, box, page), null)
})

test('waiting moves collapse and scrolls add up, keeping the order of clicks', () => {
  const at = { type: 'mouse', x: 0, y: 0, button: 'none', buttons: 0, clickCount: 0, modifiers: 0, deltaX: 0, deltaY: 10 } as const
  const move = { ...at, event: 'mouseMoved' } as const
  const wheel = { ...at, event: 'mouseWheel' } as const
  const press = { ...at, event: 'mousePressed' } as const
  assert.deepEqual(queued([press, move], { ...move, x: 5 }), [press, { ...move, x: 5 }])
  assert.deepEqual(queued([wheel], wheel), [{ ...wheel, deltaY: 20 }])
  assert.deepEqual(queued([move], press), [move, press])
})
