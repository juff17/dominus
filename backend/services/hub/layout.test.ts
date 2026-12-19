import assert from 'node:assert/strict'
import { test } from 'node:test'
import { Arrow, COLS, type Cell, Grid, type Layout, START, WIDGETS, type WidgetType, addWidget, cellsOf, check, defaultOption, editLayout, kindOf, normalize, nudge, removeWidget, setOption, setSpan, sizeFor } from './layout.ts'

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
      const d = () => Math.floor(r() * 41) - 20
      const at = cellsOf(layout, grid).find(c => c.id === id)
      const other = grid === Grid.Wide ? Grid.Narrow : Grid.Wide
      const before = cellsOf(layout, other)
      if (pick < 0.35 && at) layout = editLayout(layout, grid, at.id, { x: at.x + d(), y: at.y + d() })
      else if (pick < 0.7 && at) layout = editLayout(layout, grid, at.id, { w: at.w + d(), h: at.h + d() })
      if (pick < 0.7 && at) assert.deepEqual(cellsOf(layout, other), before, `seed ${seed} step ${step}: a ${grid} edit moved the ${other} grid`)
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
  assert.deepEqual(cellsOf(after, Grid.Wide).find(c => c.id === 'approvals'), { id: 'approvals', type: 'approvals', x: 13, y: 0, w: 5, h: 8 })
})

test('a resize stops at the smallest size, the largest size and the edge', () => {
  const small = cellsOf(editLayout(START, Grid.Wide, 'approvals', { w: 1, h: 1 }), Grid.Wide).find(c => c.id === 'approvals')
  assert.deepEqual([small?.w, small?.h], [4, 4])
  const big = cellsOf(editLayout(START, Grid.Wide, 'tickets', { w: 30, h: 99 }), Grid.Wide).find(c => c.id === 'tickets')
  assert.deepEqual([big?.w, big?.h], [5, 24])
  const wide = cellsOf(editLayout(START, Grid.Wide, 'board', { w: 18, h: 12 }), Grid.Wide).find(c => c.id === 'board')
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

test('Tickets can show all, mine or the free ones, and starts on all', () => {
  assert.deepEqual(WIDGETS.tickets.option?.choices.map(c => [c.id, c.name]), [['all', 'All'], ['mine', 'Mine'], ['free', 'Nobody on it']])
  assert.equal(defaultOption(WIDGETS.tickets), 'all')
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

test('whatever the file holds, reading gives a sound layout that passes the check', () => {
  const types = [...Object.keys(WIDGETS), 'weather', 'console', 'console']
  for (let seed = 1; seed <= 60; seed++) {
    const r = random(seed)
    const n = Math.floor(r() * 50)
    const int = (lo: number, hi: number) => lo + Math.floor(r() * (hi - lo + 1))
    const junkPlace = () => (r() < 0.1 ? 'x' : { x: int(-3, 25), y: int(-3, 60), w: int(-1, 30), h: int(-1, 40) })
    const widgets = Array.from({ length: n }, (_, i) => {
      const type = types[int(0, types.length - 1)] as string
      const k = kindOf(type)
      const option = r() < 0.3 ? (k?.option?.choices[int(0, k.option.choices.length - 1)]?.id ?? 'zz') : r() < 0.1 ? '../x' : undefined
      return { id: r() < 0.1 ? `w${int(0, 3)}` : r() < 0.05 ? 'bad id' : `w-${seed}-${i}`, type, ...(option ? { option } : {}), wide: junkPlace(), ...(r() < 0.5 ? { narrow: junkPlace() } : {}) }
    })
    const read = normalize({ version: 1, widgets })
    assert.ok(read, `seed ${seed}`)
    assertSound(read, `seed ${seed}`)
    assert.deepEqual(check(read).problems, [], `seed ${seed}`)
    assert.ok(read.widgets.filter(w => w.type === 'console').length <= 1, `seed ${seed}: two consoles`)
  }
})

test('the arrow keys move and resize a widget, and ArrowDown jumps past the widget below', () => {
  const at = (l: Layout, id: string) => cellsOf(l, Grid.Wide).find(c => c.id === id)
  const down = nudge(START, Grid.Wide, 'approvals', Arrow.Down, false)
  assert.ok((at(down, 'approvals')?.y ?? 0) > 0)
  assert.equal(at(down, 'pipelines')?.y, 0)
  assert.deepEqual(nudge(START, Grid.Wide, 'approvals', Arrow.Up, false), START)
  assert.deepEqual(nudge(START, Grid.Wide, 'approvals', Arrow.Left, false), START)
  const right = nudge(START, Grid.Wide, 'tickets', Arrow.Right, false)
  assert.equal(at(right, 'tickets')?.x, 13)
  const small = editLayout(START, Grid.Wide, 'approvals', { w: 4, h: 4 })
  assert.deepEqual(nudge(small, Grid.Wide, 'approvals', Arrow.Left, true), small)
  assert.equal(at(nudge(START, Grid.Wide, 'approvals', Arrow.Right, true), 'approvals')?.w, 6)
  assert.equal(at(nudge(START, Grid.Wide, 'approvals', Arrow.Down, true), 'approvals')?.h, 9)
})

test('ids and options from the file must be plain names, and object keys are never kinds', () => {
  const base = { id: 't', type: 'terminal', wide: { x: 0, y: 0, w: 8, h: 14 } }
  for (const option of ['../x', 'a b', 'x'.repeat(201)]) {
    assert.ok(check({ version: 1, widgets: [{ ...base, option }] }).problems.length > 0, option)
    assert.equal(normalize({ version: 1, widgets: [{ ...base, option }] })?.widgets[0]?.option, undefined, option)
  }
  const session = '9b2f5c1e-0d3a-4c5e-8f7a-1b2c3d4e5f60'
  assert.equal(check({ version: 1, widgets: [{ ...base, option: session }] }).problems.length, 0)
  for (const key of ['constructor', 'toString', '__proto__']) assert.equal(kindOf(key), undefined)
})

test('Log tail follows one service, kept as its place, and refuses anything wider or misspelled', () => {
  const base = { id: 't', type: 'log-tail', wide: { x: 0, y: 0, w: 8, h: 10 } }
  for (const option of ['prod-eu/ns/api', 'local/shop', 'local/shop/api', 'arn:aws:eks:eu-1:1:cluster%2Fprod/ns/statefulset:db']) {
    assert.deepEqual(check({ version: 1, widgets: [{ ...base, option }] }).problems, [], option)
    assert.equal(normalize({ version: 1, widgets: [{ ...base, option }] })?.widgets[0]?.option, option)
  }
  for (const option of ['prod-eu', 'prod-eu/ns', 'local', 'prod-eu/ns/api/', 'prod-eu / ns / api', 'prod-eu/ns/Not OK', '-x/ns/api', '%zz/ns/api']) {
    assert.ok(check({ version: 1, widgets: [{ ...base, option }] }).problems.length > 0, option)
    assert.equal(normalize({ version: 1, widgets: [{ ...base, option }] })?.widgets[0]?.option, undefined, option)
  }
  assert.equal(defaultOption(WIDGETS['log-tail']), '')
})

test('a time span is one the widget offers, leaves the file at its default, and survives a change of service', () => {
  const layout = addWidget({ version: 1, widgets: [] }, 'log-tail', 't')
  const set = setOption(setSpan(layout, 't', '4h'), 't', 'prod-eu/ns/api')
  assert.deepEqual([set.widgets[0]?.span, set.widgets[0]?.option], ['4h', 'prod-eu/ns/api'])
  assert.deepEqual(check(set).problems, [])
  assert.equal(normalize(set)?.widgets[0]?.span, '4h')
  assert.equal(setSpan(set, 't', '1m').widgets[0]?.span, undefined)
  assert.equal(setSpan(START, 'prs', '4h').widgets.find(w => w.id === 'prs')?.span, undefined)
  const bad = { version: 1, widgets: [{ ...set.widgets[0], span: '2h' }] }
  assert.ok(check(bad).problems.some(p => p.field === 'widgets[0].span'))
  assert.equal(normalize(bad)?.widgets[0]?.span, undefined)
})
