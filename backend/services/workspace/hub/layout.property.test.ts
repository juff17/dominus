import assert from 'node:assert/strict'

import { editedLayout, grid, savedFile } from '../../../../tests/hub-layouts.ts'
import { fc, holds } from '../../../../tests/property.ts'
import { type Cell, Grid, type Layout, cellsOf, check, editLayout, normalize } from './layout.ts'

const small = fc.integer({ min: -4, max: 40 })

function floating(cells: readonly Cell[]): string[] {
  const rests = (c: Cell) => c.y === 0 || cells.some(o => o.id !== c.id && o.y + o.h === c.y && o.x < c.x + c.w && c.x < o.x + o.w)
  return cells.filter(c => !rests(c)).map(c => c.id)
}

function assertSound(layout: Layout): void {
  assert.deepEqual(check(layout).problems, [])
  for (const on of [Grid.Wide, Grid.Narrow]) assert.deepEqual(floating(cellsOf(layout, on)), [], `a gap above these on the ${on} grid`)
}

holds('a saved layout with any numbers in it loads as one the Hub accepts, and loading it again changes nothing', fc.property(savedFile, raw => {
  const layout = normalize(raw)
  assert.ok(layout)
  assertSound(layout)
  assert.deepEqual(normalize(layout), layout)
}))

const junk = fc.oneof(fc.jsonValue(), fc.record({ version: fc.constant(1), widgets: fc.array(fc.jsonValue()) }))

holds('loading never throws, whatever the file holds', fc.property(junk, raw => void normalize(raw)))

holds('no run of edits leaves widgets on top of each other, a gap above one, or a size it can’t have', fc.property(editedLayout, assertSound))

const change = fc.oneof(fc.record({ x: small, y: small }), fc.record({ w: small, h: small }))

holds('an edit on one grid leaves the other as it was', fc.property(editedLayout, fc.nat(40), grid, change, (layout, at, on, to) => {
  const id = layout.widgets[at % layout.widgets.length]?.id ?? ''
  const other = on === Grid.Wide ? Grid.Narrow : Grid.Wide
  assert.deepEqual(cellsOf(editLayout(layout, on, id, to), other), cellsOf(layout, other))
}))
