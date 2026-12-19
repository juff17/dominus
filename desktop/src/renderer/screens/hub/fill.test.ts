import assert from 'node:assert/strict'
import { test } from 'node:test'
import { COLS, type Cell, GAP_PX, Grid, START, WIDGETS, type WidgetType, addWidget, cellsOf, check, editLayout, placeAll } from '../../../../../backend/services/hub/layout.ts'
import { bottomOf, fill, isStacked, rowsIn, unitPx } from './fill.ts'

const area = (cells: readonly Cell[]) => cells.reduce((n, c) => n + c.w * c.h, 0)
const overlap = (a: Cell, b: Cell) => a.id !== b.id && a.x < b.x + b.w && b.x < a.x + a.w && a.y < b.y + b.h && b.y < a.y + a.h
const at = (cells: readonly Cell[], id: string) => cells.find(c => c.id === id) as Cell

function assertInside(cells: readonly Cell[], cols: number, note: string) {
  for (const c of cells) {
    assert.ok(c.x >= 0 && c.y >= 0 && c.w > 0 && c.h > 0 && c.x + c.w <= cols, `${note}: ${c.id} sits outside`)
    assert.ok(!cells.some(o => overlap(c, o)), `${note}: ${c.id} overlaps`)
  }
}

test('the starting layout covers its whole grid, with no empty units, on both grids', () => {
  for (const grid of [Grid.Wide, Grid.Narrow]) {
    const placed = cellsOf(START, grid)
    const cells = fill(placed, COLS[grid])
    assertInside(cells, COLS[grid], grid)
    assert.equal(bottomOf(cells), bottomOf(placed))
    assert.equal(area(cells), COLS[grid] * bottomOf(placed))
    assert.deepEqual(fill(cells, COLS[grid]), cells, `${grid}: filling twice moves something`)
  }
  assert.deepEqual(fill(cellsOf(START, Grid.Wide), COLS.wide), cellsOf(START, Grid.Wide))
})

test('a narrow screen leaves no empty columns: pairs split evenly and the board takes the full width', () => {
  const cells = fill(cellsOf(START, Grid.Narrow), COLS.narrow)
  assert.deepEqual(['approvals', 'pipelines', 'board', 'tickets', 'sessions'].map(id => [at(cells, id).x, at(cells, id).w]), [[0, 6], [6, 6], [0, 12], [0, 6], [6, 6]])
  assert.equal(at(cells, 'approvals').h, at(cells, 'pipelines').h)
})

test('the unit shrinks and grows so the same rows fill the window, down to a readable floor', () => {
  for (const px of [600, 860, 1400]) assert.equal(unitPx(px, 33, false) * 33 - GAP_PX, px)
  assert.equal(unitPx(200, 33, false), 16)
  assert.equal(unitPx(600, 73, true), 26)
})

test('a very narrow window stacks the widgets in reading order', () => {
  assert.ok(isStacked(639) && !isStacked(640))
  const cells = fill(cellsOf(START, Grid.Narrow), COLS.narrow, true)
  assertInside(cells, COLS.narrow, 'stack')
  assert.ok(cells.every(c => c.x === 0 && c.w === COLS.narrow))
  assert.deepEqual([...cells].sort((a, b) => a.y - b.y).slice(0, 3).map(c => c.id), ['approvals', 'pipelines', 'board'])
})

test('widgets around a hole, with no line to cut along, still reach every corner without overlapping', () => {
  const pin: Cell[] = [
    { id: 'a', type: 'notes', x: 0, y: 0, w: 8, h: 4 },
    { id: 'b', type: 'notes', x: 8, y: 0, w: 4, h: 8 },
    { id: 'c', type: 'notes', x: 4, y: 8, w: 8, h: 4 },
    { id: 'd', type: 'notes', x: 0, y: 4, w: 4, h: 8 },
  ]
  for (const cols of [12, 15, 18]) {
    const cells = fill(pin, cols)
    assertInside(cells, cols, `${cols}`)
    for (const [id, x, y] of [['a', 0, 0], ['b', cols - 1, 0], ['c', cols - 1, 11], ['d', 0, 11]] as const) {
      const c = at(cells, id)
      assert.ok(c.x <= x && x < c.x + c.w && c.y <= y && y < c.y + c.h, `${cols}: ${id} left its corner`)
    }
  }
})

test('any layout fills without overlaps, and editing from what is shown stays valid', () => {
  const types = Object.keys(WIDGETS).filter(t => t !== 'console') as WidgetType[]
  let s = 7
  const r = (n: number) => {
    s = (s * 1103515245 + 12345) % 2147483648
    return Math.floor((s / 2147483648) * n)
  }
  for (let run = 0; run < 150; run++) {
    let layout = START
    for (let step = 0; step < 12; step++) {
      const grid = r(2) ? Grid.Wide : Grid.Narrow
      const id = layout.widgets[r(layout.widgets.length)]?.id ?? ''
      const kind = r(3)
      if (kind === 0) layout = addWidget(layout, types[r(types.length)] as WidgetType)
      else layout = editLayout(layout, grid, id, kind === 1 ? { x: r(18), y: r(40) } : { w: r(18), h: r(24) })
    }
    for (const grid of [Grid.Wide, Grid.Narrow]) {
      const cells = fill(cellsOf(layout, grid), COLS[grid])
      assertInside(cells, COLS[grid], `run ${run} ${grid}`)
      assert.equal(cells.length, layout.widgets.length)
      assert.deepEqual(check(placeAll(layout, grid, cells)).problems, [], `run ${run} ${grid}`)
    }
  }
})

test('rowsIn counts the rows that fit without scrolling', () => {
  assert.deepEqual([0, 17, 18, 44].map(rowsIn), [0, 0, 1, 2])
})
