export type Cell = { id: string; c: number; r: number; isDiamond?: boolean }
export type Link = { from: string; to: string }
export type Run = { axis: 'h' | 'v'; lane: number; a: number; b: number; from: number; to: number }
export type Route = Run[]

const BEND = 1.7
const CROSS = 2.6
const TURN_ON = 0.9
const SHARE = 0.55
const PORT = 1
const POINT = 3
const OUTER = 0.7
const THROUGH = 0.45
const STEP_H = 1
const STEP_V = 0.7
const PASSES = 3

type Use = { h: number; v: number; turns: number }
const MOVES = [
  [1, 0],
  [0, 1],
  [-1, 0],
  [0, -1],
] as const

export class Router {
  private readonly width: number
  private readonly height: number
  private readonly taken: Uint8Array
  private readonly used: Use[]
  private readonly edgeUse: Float64Array

  private readonly cells: Map<string, Cell>

  constructor(cells: Map<string, Cell>, cols: number, rows: number) {
    this.cells = cells
    this.width = 2 * cols + 1
    this.height = 2 * rows + 1
    this.taken = new Uint8Array(this.width * this.height)
    for (const { c, r, isDiamond } of cells.values()) this.taken[this.at(2 * c + 1, 2 * r + 1)] = isDiamond ? POINT : PORT
    this.used = Array.from({ length: this.width * this.height }, () => ({ h: 0, v: 0, turns: 0 }))
    this.edgeUse = new Float64Array(this.width * this.height * 2)
  }

  private at(x: number, y: number) {
    return y * this.width + x
  }

  private mark(path: number[], by: number) {
    for (let i = 1; i < path.length; i++) {
      const [p = 0, q = 0, n] = [path[i - 1], path[i], path[i + 1]]
      const isH = Math.abs(q - p) === 1
      const edge = Math.min(p, q) * 2 + (isH ? 0 : 1)
      this.edgeUse[edge] = (this.edgeUse[edge] ?? 0) + by
      if (n === undefined) continue
      const use = this.used[q]
      if (!use) continue
      const isNextH = Math.abs(n - q) === 1
      if (isH !== isNextH) use.turns += by
      else if (isH) use.h += by
      else use.v += by
    }
  }

  private stepCost(p: number, q: number, x: number, y: number, isH: boolean) {
    const shared = this.edgeUse[Math.min(p, q) * 2 + (isH ? 0 : 1)] ?? 0
    let cost = (isH ? STEP_H : STEP_V) + shared * (Math.max(this.taken[p] ?? 0, this.taken[q] ?? 0) || SHARE)
    if ((isH && (y === 0 || y === this.height - 1)) || (!isH && (x === 0 || x === this.width - 1))) cost += OUTER
    return cost
  }

  private passCost(p: number, x: number, y: number, isH: boolean, isTurn: boolean) {
    const use = this.used[p]
    if (!use) return 0
    const isCell = x % 2 === 1 && y % 2 === 1
    if (isTurn) return BEND + (use.h + use.v) * TURN_ON + use.turns * TURN_ON
    return (isH ? use.v : use.h) * CROSS + use.turns * TURN_ON + (isCell ? THROUGH : 0)
  }

  private find(from: Cell, to: Cell): number[] {
    const start = this.at(2 * from.c + 1, 2 * from.r + 1)
    const goal = this.at(2 * to.c + 1, 2 * to.r + 1)
    const size = this.width * this.height * 4
    const best = new Float64Array(size).fill(Infinity)
    const back = new Int32Array(size).fill(-1)
    const open: { cost: number; state: number }[] = []
    const push = (cost: number, state: number, prev: number) => {
      if (cost >= (best[state] ?? 0)) return
      best[state] = cost
      back[state] = prev
      let i = open.length
      open.push({ cost, state })
      while (i > 0) {
        const up = (i - 1) >> 1
        const [a, b] = [open[up], open[i]]
        if (!a || !b || a.cost <= b.cost) break
        open[up] = b
        open[i] = a
        i = up
      }
    }
    const pop = () => {
      const top = open[0]
      const last = open.pop()
      if (!open.length || !last) return top
      open[0] = last
      for (let i = 0; ; ) {
        let least = i
        for (const kid of [2 * i + 1, 2 * i + 2]) if ((open[kid]?.cost ?? Infinity) < (open[least]?.cost ?? Infinity)) least = kid
        const [a, b] = [open[i], open[least]]
        if (least === i || !a || !b) break
        open[i] = b
        open[least] = a
        i = least
      }
      return top
    }
    for (let d = 0; d < 4; d++) push(0, start * 4 + d, -1)
    for (let top = pop(); top; top = pop()) {
      const { cost, state } = top
      if (cost > (best[state] ?? 0)) continue
      const p = state >> 2
      const d = state & 3
      if (p === goal) return this.trace(back, state)
      const [x, y] = [p % this.width, Math.floor(p / this.width)]
      const isCell = x % 2 === 1 && y % 2 === 1
      for (let n = 0; n < 4; n++) {
        const [dx, dy] = MOVES[n] ?? MOVES[0]
        if (p === start ? n !== d : n === (d + 2) % 4 || (isCell && n !== d)) continue
        const [nx, ny] = [x + dx, y + dy]
        if (nx < 0 || ny < 0 || nx >= this.width || ny >= this.height) continue
        const q = this.at(nx, ny)
        if (this.taken[q] && q !== goal) continue
        const isH = dx !== 0
        const pass = p === start ? 0 : this.passCost(p, x, y, isH, n !== d)
        push(cost + pass + this.stepCost(p, q, nx, ny, isH), q * 4 + n, state)
      }
    }
    return [start, goal]
  }

  private trace(back: Int32Array, end: number) {
    const path: number[] = []
    for (let s = end; s >= 0; s = back[s] ?? -1) path.push(s >> 2)
    return path.reverse()
  }

  route(links: Link[]): Route[] {
    const ends = links.map(l => [this.cells.get(l.from), this.cells.get(l.to)] as const)
    const far = (i: number) => {
      const [a, b] = ends[i] ?? []
      return a && b ? Math.abs(a.c - b.c) + Math.abs(a.r - b.r) : 0
    }
    const order = links.map((_, i) => i).sort((a, b) => far(a) - far(b) || a - b)
    const paths: number[][] = links.map(() => [])
    for (let pass = 0; pass < PASSES; pass++)
      for (const i of order) {
        const [a, b] = ends[i] ?? []
        if (!a || !b) continue
        this.mark(paths[i] ?? [], -1)
        const path = this.find(a, b)
        paths[i] = path
        this.mark(path, 1)
      }
    return paths.map(p => this.runs(p))
  }

  private runs(path: number[]): Route {
    const out: Route = []
    for (let i = 1; i < path.length; i++) {
      const [p = 0, q = 0] = [path[i - 1], path[i]]
      const isH = Math.abs(q - p) === 1
      const along = (n: number) => (isH ? n % this.width : Math.floor(n / this.width))
      const lane = isH ? Math.floor(p / this.width) : p % this.width
      const last = out.at(-1)
      if (last && last.axis === (isH ? 'h' : 'v')) last.to = along(q)
      else out.push({ axis: isH ? 'h' : 'v', lane, a: 0, b: 0, from: along(p), to: along(q) })
    }
    for (const run of out) {
      run.a = Math.min(run.from, run.to)
      run.b = Math.max(run.from, run.to)
    }
    return out
  }
}
