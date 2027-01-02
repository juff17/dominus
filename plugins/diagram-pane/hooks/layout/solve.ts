import { FACE, type Point, type Rect, widest, widthOf } from './ink.ts'
import { type Cell, type Route, Router, type Run } from './route.ts'

export type Node = Cell & { w: number; h: number; isDiamond: boolean }
export type Frame = 'cols' | 'rows' | 'none' | 'sheet'
export type Wire = { from: string; to: string; lines: string[]; isBoth: boolean }
export type Plan = { nodes: Node[]; wires: Wire[]; cols: number; rows: number; frame: Frame; names: string[] }
export type Sizes = { v: number[]; h: number[]; col: number[]; row: number[] }
export type Label = { rect: Rect; isStuck: boolean; isTight: boolean }
export type Solved = {
  width: number
  height: number
  rects: Map<string, Rect>
  panels: { rect: Rect; name: string; at: Point }[]
  lines: Point[][]
  labels: (Label | undefined)[]
  sizes: Sizes
  score: number
  crossings: number
}

type Lane = { runs: number[]; spread: number }
type Seg = { wire: number; isH: boolean; at: number; a: number; b: number; lane: number; span: [number, number] }
type Zone = { before: number; after: number; least: number; lone: number }

const TRACK_V = 18
const TRACK_H = 20
const PORT_H = 24
const PORT_V = 28
const GAP = 2
const PAD = 16
const EDGE = 24
const BAND = 14
const HEADER = 40
const LONE = 42
const MAX_GROWS = 16
const DRAFT_MS = 250
const SOLVE_MS = 1000
const MAX_SWAPS = 5
const CROSSING = 90
const STUCK = 100
const NEAR = 17
const CLOSE = 3
const TIGHT = 12
const MAX_LOOSENS = 9
const TIP = 13

export const WIDEST = 1500
const TALLEST = 1000

const overlaps = (a: Rect, b: Rect, pad = 0) => a.x < b.r + pad && a.r > b.x - pad && a.y < b.b + pad && a.b > b.y - pad
const isInside = (a: Rect, b: Rect, pad = 0) => a.x >= b.x + pad && a.y >= b.y + pad && a.r <= b.r - pad && a.b <= b.b - pad
const sum = (list: number[]) => list.reduce((a, b) => a + b, 0)

class Solver {
  private readonly routes: Route[]
  private readonly runs: { run: Run; wire: number; order: number }[] = []
  private readonly lanes = new Map<string, Lane>()
  private readonly offsets: number[] = []
  private readonly tracks = new Map<string, number>()
  private readonly reach = new Map<string, number>()
  private readonly grow: { v: number[]; h: number[] }
  private readonly cells: Map<string, Node>
  private readonly nameWidth: number
  private readonly wide: number[]
  private readonly high: number[]
  private sizes: Sizes = { v: [], h: [], col: [], row: [] }
  private starts: { x: number[]; y: number[] } = { x: [], y: [] }
  private lines: Point[][] = []
  private segs: Seg[] = []
  private tips: { wire: number; rect: Rect }[] = []

  private readonly plan: Plan
  private readonly least: Sizes | undefined

  constructor(plan: Plan, least?: Sizes) {
    this.plan = plan
    this.least = least
    this.cells = new Map(plan.nodes.map(n => [n.id, n]))
    this.wide = Array.from({ length: plan.cols }, (_, c) => Math.max(least?.col[c] ?? 0, 96, plan.frame === 'cols' ? widthOf(plan.names[c] ?? '', 'group') + 4 : 0, ...plan.nodes.filter(n => n.c === c).map(n => n.w)))
    this.high = Array.from({ length: plan.rows }, (_, r) => Math.max(least?.row[r] ?? 0, 44, ...plan.nodes.filter(n => n.r === r).map(n => n.h)))
    this.routes = new Router(this.cells, plan.cols, plan.rows).route(plan.wires)
    this.grow = { v: Array.from({ length: plan.cols + 1 }, () => 0), h: Array.from({ length: plan.rows + 1 }, () => 0) }
    this.nameWidth = plan.frame === 'rows' ? widest(plan.names, 'group') : 0
    this.routes.forEach((route, wire) => {
      route.forEach((run, order) => {
        const key = `${run.axis}${run.lane}`
        const lane = this.lanes.get(key) ?? { runs: [], spread: 0 }
        lane.runs.push(this.runs.length)
        this.lanes.set(key, lane)
        this.runs.push({ run, wire, order })
        this.offsets.push(0)
      })
    })
    for (const lane of this.lanes.values()) lane.runs.sort((a, b) => this.pull(a) - this.pull(b))
  }

  private pull(i: number) {
    const mine = this.runs[i]
    if (!mine) return 0
    const route = this.routes[mine.wire] ?? []
    const before = route[mine.order - 1]
    const after = route[mine.order + 1]
    return (before ? before.from - before.to : 0) + (after ? after.to - after.from : 0)
  }

  private isClash(i: number, j: number) {
    const [p, q] = [this.runs[i]?.run, this.runs[j]?.run]
    if (!p || !q) return false
    const low = Math.max(p.a, q.a)
    const high = Math.min(p.b, q.b)
    return low < high || (low === high && low % 2 === 0)
  }

  private settle(key: string) {
    const lane = this.lanes.get(key)
    if (!lane) return
    const track = new Map<number, number>()
    for (const i of lane.runs) {
      let at = 0
      for (const [j, t] of track) if (this.isClash(i, j)) at = Math.max(at, t + 1)
      track.set(i, at)
    }
    const left = new Set(lane.runs)
    let most = 0
    let reach = 0
    for (const first of lane.runs) {
      if (!left.delete(first)) continue
      const group = [first]
      for (const i of group) for (const j of left) if (this.isClash(i, j) && left.delete(j)) group.push(j)
      const tracks = group.map(i => track.get(i) ?? 0)
      const count = Math.max(...tracks) + 1
      most = Math.max(most, count)
      const gap = this.spacing(key, count) + lane.spread
      const asks = group.flatMap((i, n) => (this.isAtDiamond(i) ? [tracks[n] ?? 0] : []))
      const middle = asks.length === 1 ? (asks[0] ?? 0) : (count - 1) / 2
      reach = Math.max(reach, Math.max(middle, count - 1 - middle) * gap)
      group.forEach((i, n) => {
        this.offsets[i] = ((tracks[n] ?? 0) - middle) * gap
      })
    }
    this.tracks.set(key, most)
    this.reach.set(key, reach)
  }

  private isAtDiamond(i: number) {
    const mine = this.runs[i]
    const wire = mine && this.plan.wires[mine.wire]
    if (!wire || mine.run.lane % 2 === 0) return false
    const last = (this.routes[mine.wire] ?? []).length - 1
    return (mine.order === 0 && this.cells.get(wire.from)?.isDiamond === true) || (mine.order === last && this.cells.get(wire.to)?.isDiamond === true)
  }

  private spacing(key: string, count: number) {
    const lane = Number(key.slice(1))
    if (key.startsWith('h')) return lane % 2 ? PORT_H : TRACK_H
    if (lane % 2 === 0) return TRACK_V
    const width = this.widthOf((lane - 1) / 2)
    return Math.min(PORT_V, (width - 32) / Math.max(1, count - 1))
  }

  private widthOf(c: number) {
    return this.wide[c] ?? 96
  }

  private zone(axis: 'v' | 'h', i: number): Zone {
    const last = axis === 'v' ? this.plan.cols : this.plan.rows
    const isFirst = i === 0
    const isLast = i === last
    const inner = !isFirst && !isLast
    const { frame } = this.plan
    if (axis === 'v') {
      if (frame === 'cols') return { before: isFirst ? EDGE : PAD, after: isLast ? EDGE : PAD, least: inner ? 36 : 0, lone: 34 }
      if (frame === 'rows') return { before: isFirst ? EDGE + PAD + this.nameWidth + 18 : 0, after: isLast ? EDGE + BAND : 0, least: inner ? 44 : 0, lone: 34 }
      return { before: isFirst ? EDGE : 0, after: isLast ? EDGE : 0, least: inner ? 48 : 0, lone: 34 }
    }
    if (frame === 'cols') return { before: isLast ? PAD : 0, after: isFirst ? HEADER : 0, least: inner ? 28 : 0, lone: LONE }
    if (frame === 'rows') return { before: isFirst ? 0 : BAND, after: isLast ? 0 : BAND, least: inner ? 12 : 0, lone: 20 }
    if (frame === 'sheet') return { before: isFirst ? HEADER : 0, after: isLast ? PAD : 0, least: inner ? 36 : 0, lone: LONE }
    return { before: 0, after: 0, least: inner ? 38 : 0, lone: LONE }
  }

  private size(axis: 'v' | 'h', i: number) {
    const key = `${axis}${2 * i}`
    const { before, after, least, lone } = this.zone(axis, i)
    const count = this.tracks.get(key) ?? 0
    const gap = (axis === 'v' ? TRACK_V : TRACK_H) + (this.lanes.get(key)?.spread ?? 0)
    const tracks = count ? (count - 1) * gap + (least ? Math.max(least, 30) : lone) : least
    return Math.max(this.least?.[axis][i] ?? 0, before + after + tracks + (this.grow[axis][i] ?? 0))
  }

  private place() {
    const { cols, rows } = this.plan
    const v = this.grow.v.map((_, i) => this.size('v', i))
    const h = this.grow.h.map((_, i) => this.size('h', i))
    const col = Array.from({ length: cols }, (_, c) => this.widthOf(c))
    const row = Array.from({ length: rows }, (_, r) => {
      return Math.max(this.high[r] ?? 44, 2 * (this.reach.get(`h${2 * r + 1}`) ?? 0) + 28)
    })
    this.sizes = { v, h, col, row }
    const stack = (gaps: number[], sizes: number[]) => {
      const out = [0]
      gaps.forEach((gap, i) => {
        out.push((out.at(-1) ?? 0) + gap)
        out.push((out.at(-1) ?? 0) + (sizes[i] ?? 0))
      })
      return out
    }
    this.starts = { x: stack(v, col), y: stack(h, row) }
  }

  private coord(i: number) {
    const run = this.runs[i]?.run
    if (!run) return 0
    const off = this.offsets[i] ?? 0
    const isH = run.axis === 'h'
    const starts = isH ? this.starts.y : this.starts.x
    const low = starts[run.lane] ?? 0
    const high = starts[run.lane + 1] ?? low
    if (run.lane % 2 === 0) {
      const { before, after } = this.zone(isH ? 'h' : 'v', run.lane / 2)
      return (low + before + high - after) / 2 + off
    }
    const middle = (low + high) / 2
    if (isH || run.a > 0 || this.plan.frame !== 'cols') return middle + off
    const clear = low + widthOf(this.plan.names[(run.lane - 1) / 2] ?? '', 'group') + 10 - Math.min(0, off)
    return Math.min(high - 14, Math.max(middle + off, clear + off))
  }

  rect(node: Node): Rect {
    const x = this.starts.x[2 * node.c + 1] ?? 0
    const r = this.starts.x[2 * node.c + 2] ?? 0
    const y = this.starts.y[2 * node.r + 1] ?? 0
    const b = this.starts.y[2 * node.r + 2] ?? 0
    if (!node.isDiamond) return { x, y, r, b }
    const [cx, cy] = [(x + r) / 2, (y + b) / 2]
    return { x: cx - node.w / 2, y: cy - node.h / 2, r: cx + node.w / 2, b: cy + node.h / 2 }
  }

  private edgeOf(node: Node, run: Run, at: number, isAway: boolean, gap: number) {
    const { x, y, r, b } = this.rect(node)
    const isH = run.axis === 'h'
    const isUp = isAway ? run.to > run.from : run.from > run.to
    const cut = node.isDiamond ? (isH ? (Math.abs(at - (y + b) / 2) / (b - y)) * (r - x) : (Math.abs(at - (x + r) / 2) / (r - x)) * (b - y)) : 0
    if (isH) return isUp ? r - cut + gap : x + cut - gap
    return isUp ? b - cut + gap : y + cut - gap
  }

  private trace() {
    this.segs = []
    let index = 0
    this.lines = this.routes.map((route, wire) => {
      const { from, to, isBoth } = this.plan.wires[wire] ?? { from: '', to: '', isBoth: false }
      const [a, b] = [this.cells.get(from), this.cells.get(to)]
      const first = route[0]
      const last = route.at(-1)
      const ats = route.map(() => this.coord(index++))
      if (!a || !b || !first || !last) return []
      const point = (isH: boolean, along: number, at: number): Point => (isH ? { x: along, y: at } : { x: at, y: along })
      const points = [point(first.axis === 'h', this.edgeOf(a, first, ats[0] ?? 0, true, isBoth ? GAP : 0), ats[0] ?? 0)]
      for (let i = 1; i < route.length; i++) points.push(point(route[i]?.axis === 'v', ats[i] ?? 0, ats[i - 1] ?? 0))
      points.push(point(last.axis === 'h', this.edgeOf(b, last, ats.at(-1) ?? 0, false, GAP), ats.at(-1) ?? 0))
      route.forEach((run, i) => {
        const [p, q] = [points[i], points[i + 1]]
        if (!p || !q) return
        const isH = run.axis === 'h'
        const [s, t] = isH ? [p.x, q.x] : [p.y, q.y]
        this.segs.push({ wire, isH, at: ats[i] ?? 0, a: Math.min(s, t), b: Math.max(s, t), lane: run.lane, span: [run.a, run.b] })
      })
      return points
    })
  }

  private point() {
    this.tips = this.lines.flatMap((points, wire) => {
      const [p, q] = [points.at(-2), points.at(-1)]
      if (!p || !q) return []
      const [dx, dy] = [Math.sign(p.x - q.x) * TIP, Math.sign(p.y - q.y) * TIP]
      const [sx, sy] = [dx ? 0 : TIP / 2, dy ? 0 : TIP / 2]
      return [{ wire, rect: { x: Math.min(q.x, q.x + dx) - sx, y: Math.min(q.y, q.y + dy) - sy, r: Math.max(q.x, q.x + dx) + sx, b: Math.max(q.y, q.y + dy) + sy } }]
    })
  }

  private lay() {
    for (const key of this.lanes.keys()) this.settle(key)
    this.place()
    this.trace()
  }

  private crossings() {
    let count = 0
    const across = this.segs.filter(s => s.isH)
    const down = this.segs.filter(s => !s.isH)
    for (const h of across) for (const v of down) if (h.wire !== v.wire && v.at > h.a - 3 && v.at < h.b + 3 && h.at > v.a - 3 && h.at < v.b + 3) count++
    for (const list of [across, down])
      for (let i = 0; i < list.length; i++)
        for (let j = i + 1; j < list.length; j++) {
          const [s, t] = [list[i], list[j]]
          if (s && t && s.wire !== t.wire && Math.abs(s.at - t.at) < 5 && Math.min(s.b, t.b) - Math.max(s.a, t.a) > 2) count += 4
        }
    return count
  }

  private relay(key: string) {
    this.settle(key)
    this.place()
    this.trace()
  }

  private untangle(passes: number, ms: number) {
    const until = performance.now() + ms
    this.lay()
    const weigh = () => this.crossings() * 100 + sum(this.segs.map(s => s.b - s.a)) / 1000
    let now = weigh()
    for (let pass = 0; pass < passes && now >= 100; pass++) {
      const was = now
      for (const [key, lane] of this.lanes)
        for (let i = 0; i < lane.runs.length; i++)
          for (let j = i + 1; j < lane.runs.length; j++) {
            if (performance.now() > until) return this.lay()
            const [p, q] = [lane.runs[i], lane.runs[j]]
            if (p === undefined || q === undefined || !this.isClash(p, q)) continue
            const before = [...lane.runs]
            const [moved] = lane.runs.splice(i, 1)
            if (moved !== undefined) lane.runs.splice(j, 0, moved)
            this.relay(key)
            const next = weigh()
            if (next < now - 1e-6) now = next
            else {
              lane.runs = before
              this.settle(key)
            }
          }
      if (now >= was) break
    }
    this.lay()
  }

  panels(): Solved['panels'] {
    const { frame, names, cols, rows } = this.plan
    const [width, height] = [this.starts.x.at(-1) ?? 0, this.starts.y.at(-1) ?? 0]
    const top = (this.starts.y[1] ?? 0) - HEADER
    if (frame === 'cols')
      return Array.from({ length: cols }, (_, c) => {
        const x = (this.starts.x[2 * c + 1] ?? 0) - PAD
        const b = (this.starts.y[2 * rows] ?? 0) + PAD
        return { rect: { x, y: top, r: (this.starts.x[2 * c + 2] ?? 0) + PAD, b }, name: names[c] ?? '', at: { x: x + PAD, y: top + 25 } }
      })
    if (frame === 'rows')
      return Array.from({ length: rows }, (_, r) => {
        const [y, b] = [(this.starts.y[2 * r + 1] ?? 0) - BAND, (this.starts.y[2 * r + 2] ?? 0) + BAND]
        return { rect: { x: EDGE, y, r: width - EDGE, b }, name: names[r] ?? '', at: { x: EDGE + PAD, y: (y + b) / 2 + 4 } }
      })
    if (frame === 'sheet') return [{ rect: { x: 0, y: 0, r: width, b: height }, name: names[0] ?? '', at: { x: PAD, y: 26 } }]
    return []
  }

  private spots(wire: number, w: number, h: number): { rect: Rect; cost: number }[] {
    const out: { rect: Rect; cost: number }[] = []
    const mine = this.segs.filter(s => s.wire === wire)
    const longest = Math.max(...mine.map(s => s.b - s.a))
    const start = this.lines[wire]?.[0]
    const isBranch = this.cells.get(this.plan.wires[wire]?.from ?? '')?.isDiamond === true
    const far = (x: number, y: number) => (isBranch && start ? (Math.abs(x + w / 2 - start.x) + Math.abs(y + h / 2 - start.y)) * 0.06 : 0)
    for (const s of mine) {
      const middle = (s.a + s.b) / 2
      const short = (1 - (s.b - s.a) / (longest || 1)) * 3
      if (s.isH) {
        const [low, high] = [s.a + 5, s.b - w - 5]
        const count = Math.max(0, Math.floor((high - low) / 10))
        for (let i = 0; i <= count; i++) {
          const x = high < low ? middle - w / 2 : count ? low + ((high - low) * i) / count : (low + high) / 2
          const cost = short + Math.abs(x + w / 2 - middle) * 0.02 + (high < low ? 8 : 0)
          out.push({ rect: { x, y: s.at - 4 - h, r: x + w, b: s.at - 4 }, cost }, { rect: { x, y: s.at + 5, r: x + w, b: s.at + 5 + h }, cost: cost + 1.2 })
        }
        continue
      }
      const [low, high] = [s.a + 3, s.b - h - 3]
      const count = Math.max(0, Math.floor((high - low) / 8))
      for (let i = 0; i <= count; i++) {
        const y = high < low ? middle - h / 2 : count ? low + ((high - low) * i) / count : (low + high) / 2
        const cost = short + 0.8 + Math.abs(y + h / 2 - middle) * 0.02 + (high < low ? 4 : 0)
        out.push({ rect: { x: s.at + 7, y, r: s.at + 7 + w, b: y + h }, cost }, { rect: { x: s.at - 7 - w, y, r: s.at - 7, b: y + h }, cost: cost + 0.6 })
      }
    }
    return out.map(({ rect, cost }) => ({ rect, cost: cost + far(rect.x, rect.y) }))
  }

  private clash(rect: Rect, wire: number, still: { rects: Rect[]; names: Rect[]; panels: Rect[] }, labels: (Label | undefined)[]) {
    const [width, height] = [this.starts.x.at(-1) ?? 0, this.starts.y.at(-1) ?? 0]
    let cost = rect.x < 4 || rect.y < 0 || rect.r > width - 4 || rect.b > height ? STUCK : 0
    for (const r of still.rects) if (overlaps(rect, r, 3)) cost += STUCK
    for (const r of still.names) if (overlaps(rect, r, 4)) cost += STUCK
    for (const r of still.panels) if (overlaps(rect, r, 4) && !isInside(rect, r, 4)) cost += STUCK
    labels.forEach((l, i) => {
      if (l && i !== wire && overlaps(rect, l.rect, 4)) cost += STUCK
    })
    for (const tip of this.tips) if (overlaps(rect, tip.rect, tip.wire === wire ? 3 : 1)) cost += STUCK
    for (const s of this.segs) {
      const line = s.isH ? { x: s.a, y: s.at, r: s.b, b: s.at } : { x: s.at, y: s.a, r: s.at, b: s.b }
      if (overlaps(rect, line, 2)) cost += STUCK
      else if (s.wire !== wire && overlaps(rect, line, NEAR)) cost += TIGHT
    }
    return cost
  }

  private label(): (Label | undefined)[] {
    this.point()
    const panels = this.panels()
    const names = panels.map(p => ({ x: p.at.x, y: p.at.y - 10, r: p.at.x + widthOf(p.name, 'group'), b: p.at.y + 3 }))
    const still = { rects: this.plan.nodes.map(n => this.rect(n)), names, panels: panels.map(p => p.rect) }
    const { wires } = this.plan
    const labels: (Label | undefined)[] = wires.map(() => undefined)
    const sized = wires.map((w, i) => ({ i, w: widest(w.lines, 'label') + 2, h: w.lines.length * FACE.label.line - 1, has: w.lines.length > 0 })).filter(s => s.has && this.segs.some(g => g.wire === s.i))
    const free = sized.map(s => {
      const spots = this.spots(s.i, s.w, s.h).map(p => ({ rect: p.rect, cost: p.cost + this.clash(p.rect, s.i, still, []) }))
      return { ...s, spots, room: spots.filter(p => p.cost < STUCK).length }
    })
    free.sort((a, b) => a.room - b.room)
    for (let pass = 0; pass < 3; pass++)
      for (const { i, spots } of free) {
        let best: { rect: Rect; cost: number } | undefined
        for (const spot of spots) {
          if (best && spot.cost >= best.cost) continue
          const cost = spot.cost + labels.reduce((n, l, j) => n + (l && j !== i ? (overlaps(spot.rect, l.rect, 4) ? STUCK : overlaps(spot.rect, l.rect, 14) ? CLOSE : 0) : 0), 0)
          if (!best || cost < best.cost) best = { rect: spot.rect, cost }
        }
        if (best) labels[i] = { rect: best.rect, isStuck: best.cost >= STUCK, isTight: best.cost >= TIGHT }
      }
    return labels
  }

  private wider(wire: number, turn: number): [string, number][] {
    const lines = this.plan.wires[wire]?.lines ?? []
    const need = widest(lines, 'label') + 34
    const mine = this.segs.filter(s => s.wire === wire).sort((a, b) => b.b - b.a - (a.b - a.a))
    const flat = mine.find(s => s.isH)
    const even = ([a, b]: [number, number]) => Array.from({ length: b - a + 1 }, (_, i) => a + i).filter(n => n % 2 === 0)
    if (flat && (turn % 3 !== 2 || mine.every(s => s.isH))) {
      const inner = even(flat.span).filter(n => n > 0 && n < 2 * this.plan.cols)
      const lanes = inner.length ? inner : even(flat.span)
      const widestLane = lanes.sort((a, b) => (this.sizes.v[b / 2] ?? 0) - (this.sizes.v[a / 2] ?? 0))[0] ?? 0
      const c = widestLane / 2
      const { before, after } = this.zone('v', c)
      const room = (this.sizes.v[c] ?? 0) - before - after - ((this.tracks.get(`v${widestLane}`) ?? 0) ? 14 : 0)
      const lane = this.lanes.get(`h${flat.lane}`)
      if (lane && turn % 3 === 1 && (this.tracks.get(`h${flat.lane}`) ?? 0) > 1) lane.spread = Math.min(16, lane.spread + 6)
      const wider: [string, number] = [`v${c}`, Math.max(12, need - room)]
      return flat.lane % 2 ? [wider] : need > room ? [wider, [`h${flat.lane / 2}`, 10]] : [[`h${flat.lane / 2}`, 10]]
    }
    const tall = mine.find(s => !s.isH)
    if (!tall) return []
    const rows = even(tall.span)
    const r = (rows[Math.floor(rows.length / 2)] ?? 0) / 2
    const high = lines.length * FACE.label.line
    const { before, after } = this.zone('h', r)
    const short = high + 10 - ((this.sizes.h[r] ?? 0) - before - after)
    if (turn % 3 === 0 && (turn > 0 || short > 0 || tall.b - tall.a < high + TIP + 8)) return [[`h${r}`, Math.max(6, short)]]
    const c = turn % 3 === 2 ? Math.floor(tall.lane / 2) : Math.min(this.plan.cols, Math.ceil(tall.lane / 2))
    return [[`v${c}`, 48]]
  }

  solve(isDraft: boolean): Solved {
    if (isDraft) this.untangle(1, DRAFT_MS)
    else this.untangle(MAX_SWAPS, SOLVE_MS)
    const until = performance.now() + SOLVE_MS
    let labels: (Label | undefined)[] = isDraft ? [] : this.label()
    for (let turn = 0; turn < MAX_GROWS && !isDraft && performance.now() < until; turn++) {
      const stuck = labels.flatMap((l, i) => (l?.isStuck || (l?.isTight && turn < MAX_LOOSENS) ? [i] : []))
      if (!stuck.length) break
      const wants = new Map<string, number>()
      for (const i of stuck) for (const [key, by] of this.wider(i, turn)) wants.set(key, Math.max(wants.get(key) ?? 0, by))
      for (const [key, by] of wants) {
        const gaps = this.grow[key.startsWith('v') ? 'v' : 'h']
        const i = Number(key.slice(1))
        gaps[i] = (gaps[i] ?? 0) + by
      }
      this.lay()
      labels = this.label()
    }
    const [width, height] = [this.starts.x.at(-1) ?? 0, this.starts.y.at(-1) ?? 0]
    const crossings = this.crossings()
    const bends = sum(this.routes.map(r => Math.max(0, r.length - 1)))
    const length = sum(this.segs.map(s => s.b - s.a))
    const stuck = labels.filter(l => l?.isStuck).length
    const big = Math.max(0, Math.max(width / WIDEST, height / TALLEST) - 0.75)
    return {
      width,
      height,
      rects: new Map(this.plan.nodes.map(n => [n.id, this.rect(n)])),
      panels: this.panels(),
      lines: this.lines,
      labels,
      sizes: this.sizes,
      crossings,
      score: crossings * CROSSING + bends * 14 + length / 30 + stuck * 250 + labels.filter(l => l?.isTight).length * 20 + big * 600,
    }
  }
}

export const solve = (plan: Plan, least?: Sizes): Solved => new Solver(plan, least).solve(false)
export const draft = (plan: Plan): Solved => new Solver(plan).solve(true)
