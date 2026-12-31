import assert from 'node:assert/strict'

import { COLS, cellsOf, check, placeAll } from '../../../../../backend/services/workspace/hub/layout.ts'
import { editedLayout, grid } from '../../../../../tests/hub-layouts.ts'
import { fc, holds } from '../../../../../tests/property.ts'
import { bottomOf, fill } from './fill.ts'

holds('widgets stretched to fill the screen reach its edges, never overlap, and can be edited from there', fc.property(editedLayout, grid, fc.boolean(), (layout, on, asStack) => {
  const cells = cellsOf(layout, on)
  const filled = fill(cells, COLS[on], asStack)
  assert.deepEqual(filled.map(c => c.id), cells.map(c => c.id))
  assert.deepEqual(filled.filter(c => c.x < 0 || c.y < 0 || c.w < 1 || c.h < 1 || c.x + c.w > COLS[on]), [])
  if (filled.length > 0) {
    assert.deepEqual([Math.min(...filled.map(c => c.x)), Math.max(...filled.map(c => c.x + c.w))], [0, COLS[on]])
    if (!asStack) assert.equal(bottomOf(filled), bottomOf(cells))
  }
  if (asStack) assert.deepEqual(filled.filter(c => c.x !== 0 || c.w !== COLS[on]), [])
  const overlap = filled.find((a, i) => filled.slice(i + 1).some(b => a.x < b.x + b.w && b.x < a.x + a.w && a.y < b.y + b.h && b.y < a.y + a.h))
  assert.equal(overlap, undefined)
  assert.deepEqual(check(placeAll(layout, on, filled)).problems, [])
}))
