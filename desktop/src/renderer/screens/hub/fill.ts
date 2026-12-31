import { type Cell, GAP_PX, ROW_PX } from '../../../../../backend/services/workspace/hub/layout.ts'

const STACK_BELOW_PX = 640
const MIN_UNIT_PX = 16

type Span = { at: number; size: number }
type Box = { x: Span; y: Span }
type Axis = keyof Box
type Item = Box & { cell: Cell }

export const isStacked = (innerPx: number): boolean => innerPx < STACK_BELOW_PX
export const rowsIn = (px: number): number => Math.max(0, Math.floor((px + GAP_PX) / ROW_PX))
export const bottomOf = (cells: readonly Cell[]): number => Math.max(1, ...cells.map(c => c.y + c.h))
export const unitPx = (viewPx: number, rows: number, asStack: boolean): number => Math.max(asStack ? ROW_PX : MIN_UNIT_PX, (viewPx + GAP_PX) / rows)

const end = (s: Span): number => s.at + s.size
const meets = (a: Span, b: Span): boolean => a.at < end(b) && b.at < end(a)

function spanOf(items: readonly Item[], axis: Axis): Span {
  const at = Math.min(...items.map(i => i[axis].at))
  return { at, size: Math.max(...items.map(i => end(i[axis]))) - at }
}

function slice(items: readonly Item[], axis: Axis): Item[][] {
  const out: Item[][] = []
  let edge = Number.NEGATIVE_INFINITY
  for (const it of [...items].sort((a, b) => a[axis].at - b[axis].at)) {
    if (it[axis].at >= edge) out.push([])
    out[out.length - 1]?.push(it)
    edge = Math.max(edge, end(it[axis]))
  }
  return out
}

function share(total: number, naturals: readonly number[]): number[] {
  const sizes = [...naturals]
  for (let left = total - naturals.reduce((a, b) => a + b, 0); left > 0; left--) {
    const wants = naturals.map((n, i) => n / ((sizes[i] ?? 0) + 1))
    const most = wants.indexOf(Math.max(...wants))
    sizes[most] = (sizes[most] ?? 0) + 1
  }
  return sizes
}

function grow(items: readonly Item[], box: Box): Item[] {
  const spans = { x: spanOf(items, 'x'), y: spanOf(items, 'y') }
  const scaled = (s: Span, axis: Axis): Span => {
    const to = (n: number) => box[axis].at + Math.round(((n - spans[axis].at) * box[axis].size) / spans[axis].size)
    return { at: to(s.at), size: to(end(s)) - to(s.at) }
  }
  const out = items.map(i => ({ ...i, x: scaled(i.x, 'x'), y: scaled(i.y, 'y') }))
  for (const it of out) {
    for (const [axis, across] of [['x', 'y'], ['y', 'x']] as const) {
      const beside = out.filter(o => o !== it && meets(o[across], it[across]))
      const from = Math.max(box[axis].at, ...beside.filter(o => end(o[axis]) <= it[axis].at).map(o => end(o[axis])))
      const to = Math.min(end(box[axis]), ...beside.filter(o => o[axis].at >= end(it[axis])).map(o => o[axis].at))
      it[axis] = { at: from, size: to - from }
    }
  }
  return out
}

function tile(items: readonly Item[], box: Box): Item[] {
  const [only] = items
  if (only && items.length === 1) return [{ ...only, ...box }]
  for (const axis of ['y', 'x'] as const) {
    const groups = slice(items, axis)
    if (groups.length < 2) continue
    const sizes = share(box[axis].size, groups.map(g => spanOf(g, axis).size))
    let at = box[axis].at
    return groups.flatMap((g, i) => {
      const own = { at, size: sizes[i] ?? 0 }
      at = end(own)
      return tile(g, { ...box, [axis]: own })
    })
  }
  return grow(items, box)
}

function stack(cells: readonly Cell[], cols: number): Cell[] {
  let y = 0
  return [...cells]
    .sort((a, b) => a.y - b.y || a.x - b.x)
    .map(c => {
      const next = { ...c, x: 0, y, w: cols }
      y += c.h
      return next
    })
}

export function fill(cells: readonly Cell[], cols: number, asStack = false): Cell[] {
  if (!cells.length) return []
  const items = (asStack ? stack(cells, cols) : cells).map(cell => ({ cell, x: { at: cell.x, size: cell.w }, y: { at: cell.y, size: cell.h } }))
  const by = new Map(tile(items, { x: { at: 0, size: cols }, y: { at: 0, size: bottomOf(items.map(i => i.cell)) } }).map(i => [i.cell.id, i]))
  return cells.map(c => {
    const i = by.get(c.id)
    return i ? { ...c, x: i.x.at, y: i.y.at, w: i.x.size, h: i.y.size } : c
  })
}
