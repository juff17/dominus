import assert from 'node:assert/strict'
import { test } from 'node:test'
import { COLS, type Cell, Grid, type Layout, START, WIDGETS, type WidgetType, addWidget, cellsOf, check, editLayout, normalize, removeWidget, setOption, sizeFor } from './layout.ts'

const overlap = (a: Cell, b: Cell) => a.id !== b.id && a.x < b.x + b.w && b.x < a.x + a.w && a.y < b.y + b.h && b.y < a.y + a.h

function assertSound(layout: Layout, note: string) {
  for (const grid of [Grid.Wide, Grid.Narrow]) {
    const cells = cellsOf(layout, grid)
    const cols = COLS[grid]
    for (const c of cells) {
      const s = sizeFor(WIDGETS[c.type], cols)
      assert.ok(c.w >= s.minW && c.w <= s.maxW && c.h >= s.minH && c.h <= s.maxH, `${note}: ${c.id} is ${c.w} × ${c.h} on ${grid}`)
      assert.ok(c.x >= 0 && c.x + c.w <= cols && c.y >= 0, `${note}: ${c.id} sits outside the ${grid} grid`)
      assert.ok(!cells.some(o => overlap(c, o)), `${note}: ${c.id} overlaps on ${grid}`)
      const above = { ...c, y: c.y - 1, h: 1, id: '\0' }
      assert.ok(c.y === 0 || cells.some(o => overlap(above, o)), `${note}: ${c.id} has a gap above it on ${grid}`)
    }
  }
}

function random(seed: number) {
  let s = seed
  return () => {
    s = (s * 1103515245 + 12345) % 2147483648
    return s / 2147483648
  }
}

test('the starting layout is sound on both grids and passes its own check', () => {
  assertSound(START, 'start')
  assert.equal(check(START).problems.length, 0)
  assert.ok(START.widgets.every(w => w.narrow))
})

test('no run of moves, resizes, adds and removes leaves an overlap, a gap above a widget, or a size outside its limits', () => {
  const types = Object.keys(WIDGETS).filter(t => t !== 'console') as WidgetType[]
  for (let seed = 1; seed <= 40; seed++) {
    const r = random(seed)
    let layout = START
    for (let step = 0; step < 60; step++) {
      const grid = r() < 0.5 ? Grid.Wide : Grid.Narrow
      const ids = layout.widgets.map(w => w.id)
      const id = ids[Math.floor(r() * ids.length)]
      const pick = r()
      const d = () => Math.floor(r() * 9) - 4
      const at = cellsOf(layout, grid).find(c => c.id === id)
      if (pick < 0.35 && at) layout = editLayout(layout, grid, at.id, { x: at.x + d(), y: at.y + d() })
      else if (pick < 0.7 && at) layout = editLayout(layout, grid, at.id, { w: at.w + d(), h: at.h + d() })
      else if (pick < 0.85 && layout.widgets.length < 30) layout = addWidget(layout, types[Math.floor(r() * types.length)] as WidgetType)
      else if (id) layout = removeWidget(layout, id)
      assertSound(layout, `seed ${seed} step ${step}`)
      assert.equal(check(layout).problems.length, 0, `seed ${seed} step ${step}: ${JSON.stringify(check(layout).problems)}`)
    }
  }
})

test('moving on one grid leaves the other grid as it was', () => {
  const before = cellsOf(START, Grid.Narrow)
  const after = editLayout(START, Grid.Wide, 'approvals', { x: 13, y: 0 })
  assert.deepEqual(cellsOf(after, Grid.Narrow), before)
  assert.notDeepEqual(cellsOf(after, Grid.Wide), cellsOf(START, Grid.Wide))
})

test('a resize stops at the smallest size, the largest size and the edge', () => {
  const small = cellsOf(editLayout(START, Grid.Wide, 'approvals', { w: 1, h: 1 }), Grid.Wide).find(c => c.id === 'approvals')
  assert.deepEqual([small?.w, small?.h], [4, 4])
  const big = cellsOf(editLayout(START, Grid.Wide, 'tickets', { w: 30, h: 99 }), Grid.Wide).find(c => c.id === 'tickets')
  assert.deepEqual([big?.w, big?.h], [5, 24])
  const wide = cellsOf(editLayout(START, Grid.Wide, 'board', { w: 18 }), Grid.Wide).find(c => c.id === 'board')
  assert.equal(wide?.w, 13)
})

test('an added widget lands in the first space it fits, reading left to right and down', () => {
  const empty: Layout = { version: 1, widgets: [] }
  const one = addWidget(empty, 'approvals', 'a')
  const two = addWidget(one, 'notes', 'b')
  assert.deepEqual(two.widgets.map(w => [w.wide.x, w.wide.y]), [
    [0, 0],
    [5, 0],
  ])
})

test('an option equal to the default is left out', () => {
  assert.equal(setOption(START, 'prs', 'all').widgets.find(w => w.id === 'prs')?.option, undefined)
  assert.equal(setOption(START, 'prs', 'mine').widgets.find(w => w.id === 'prs')?.option, 'mine')
})

test('check refuses a layout that breaks a rule', () => {
  const base = START.widgets[0] as Layout['widgets'][number]
  const cases: [string, unknown][] = [
    ['version', { version: 2, widgets: [] }],
    ['too small', { version: 1, widgets: [{ ...base, wide: { x: 0, y: 0, w: 1, h: 1 } }] }],
    ['past the edge', { version: 1, widgets: [{ ...base, wide: { x: 16, y: 0, w: 5, h: 8 } }] }],
    ['bad id', { version: 1, widgets: [{ ...base, id: 'no spaces' }] }],
    ['twice', { version: 1, widgets: [base, { ...base, wide: { x: 6, y: 0, w: 5, h: 8 } }] }],
    ['overlap', { version: 1, widgets: [base, { ...base, id: 'x', wide: { x: 2, y: 2, w: 5, h: 8 } }] }],
    ['option', { version: 1, widgets: [{ ...base, type: 'prs', option: 'nope', wide: { x: 0, y: 0, w: 5, h: 9 } }] }],
    ['two consoles', { version: 1, widgets: [{ id: 'c1', type: 'console', wide: { x: 0, y: 0, w: 8, h: 10 } }, { id: 'c2', type: 'console', wide: { x: 8, y: 0, w: 8, h: 10 } }] }],
    ['too many', { version: 1, widgets: Array.from({ length: 41 }, (_, i) => ({ id: `w${i}`, type: 'notes', wide: { x: 0, y: i * 5, w: 5, h: 5 } })) }],
  ]
  for (const [name, raw] of cases) assert.ok(check(raw).problems.length > 0, name)
})

test('a widget of an unknown kind passes the check and survives reading', () => {
  const raw = { version: 1, widgets: [{ id: 'later', type: 'weather', option: 'oslo', wide: { x: 0, y: 3, w: 4, h: 4 } }, { id: 'a', type: 'approvals', wide: { x: 0, y: 0, w: 5, h: 8 } }] }
  assert.equal(check(raw).problems.length, 0)
  const read = normalize(raw)
  assert.deepEqual(read?.widgets.find(w => w.id === 'later'), raw.widgets[0])
})

test('reading pulls sizes into their limits and settles overlaps', () => {
  const read = normalize({
    version: 1,
    widgets: [
      { id: 'a', type: 'approvals', wide: { x: 0, y: 5, w: 1, h: 99 } },
      { id: 'b', type: 'notes', wide: { x: 0, y: 5, w: 5, h: 5 } },
      { id: 'b', type: 'notes', wide: { x: 9, y: 0, w: 5, h: 5 } },
      { id: 'c', type: 'nope!', wide: { x: 0, y: 0, w: 5, h: 5 } },
      'junk',
    ],
  })
  assert.ok(read)
  assert.deepEqual(read.widgets.map(w => w.id), ['a', 'b'])
  assertSound(read, 'normalized')
  assert.deepEqual(cellsOf(read, Grid.Wide).find(c => c.id === 'a'), { id: 'a', type: 'approvals', x: 0, y: 0, w: 4, h: 20 })
})

test('reading something that isn’t a layout gives null', () => {
  for (const raw of [null, [], 'x', { version: 1 }, { version: 9, widgets: [] }]) assert.equal(normalize(raw), null)
})
