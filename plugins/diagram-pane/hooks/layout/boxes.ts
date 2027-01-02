import { balance, FACE, INK, labelInk, lineOf, linesAt, panelOf, type Rect, rectOf, roundPath, type Sheet, STROKE, textAt, widest, wrap } from './ink.ts'
import { draft, type Frame, type Node, type Plan, type Sizes, solve, type Solved, WIDEST } from './solve.ts'
import type { Arrow, Box, Group, Legend, Spec, Tone } from './spec.ts'

type Spot = { c: number; r: number }
type Places = Map<string, Spot>
type Slot = { main: number; free: number }
type Drawn = { box: Box; name: string[]; detail: string[]; w: number; h: number }

const NAME_MOST = 170
const DETAIL_MOST = 180
const ASK_MOST = 118
const LABEL_MOST = 132
const BOX_PAD = 14
const MOST_STARTS = 10
const START_WORK = 300
const BEST = 8
const MOST_WORK = 120_000
const TURNED = 25
const MOST_TRIES = 160
const FINALS = 3
const NEARBY = 30
const MOST_MS = 1500
const BACKWARD = 16
const UPHILL = 2
const LEAN = 0.08
const WEIGHT: Record<Tone, number> = { plain: 1, accent: 1.4, dashed: 0.7, gone: 0.7 }

const measured = (box: Box): Drawn => {
  if (box.isDecision) {
    const name = balance(box.detail ? `${box.name} ${box.detail}` : box.name, ASK_MOST, 'name')
    const text = name.length * FACE.name.line
    const h = Math.max(72, text * 1.5 + 42)
    return { box, name, detail: [], w: widest(name, 'name') / (1 - text / h) + 22, h }
  }
  const name = balance(box.name, NAME_MOST, 'name')
  const detail = balance(box.detail, DETAIL_MOST, 'detail')
  return { box, name, detail, w: Math.max(widest(name, 'name'), widest(detail, 'detail')) + 2 * BOX_PAD, h: 22 + name.length * FACE.name.line + detail.length * FACE.detail.line }
}

const wireOf = ({ from, to, label, isBoth }: Arrow) => ({ from, to, isBoth, lines: balance(label, LABEL_MOST, 'label') })

const side = (p: Slot, q: Slot, r: Slot) => (q.main - p.main) * (r.free - p.free) - (q.free - p.free) * (r.main - p.main)
const crosses = (a: Slot, b: Slot, c: Slot, d: Slot) => {
  if (Math.max(a.main, b.main) < Math.min(c.main, d.main) || Math.max(c.main, d.main) < Math.min(a.main, b.main)) return false
  if (Math.max(a.free, b.free) < Math.min(c.free, d.free) || Math.max(c.free, d.free) < Math.min(a.free, b.free)) return false
  return side(a, b, c) * side(a, b, d) < 0 && side(c, d, a) * side(c, d, b) < 0
}

type Problem = { ids: string[]; main: Map<string, number>; links: { from: string; to: string; isForward: boolean; weight: number }[]; size: number; isFlow: boolean; steps?: Map<string, number> }

function rough({ links, isFlow }: Problem, at: Map<string, Slot>) {
  let cost = 0
  const ends = links.flatMap(l => {
    const [a, b] = [at.get(l.from), at.get(l.to)]
    return a && b ? [{ l, a, b }] : []
  })
  const all = [...at.values()]
  for (const s of all) cost += s.free * LEAN
  for (const { l, a, b } of ends) {
    const [dm, df] = [Math.abs(a.main - b.main), Math.abs(a.free - b.free)]
    cost += (dm + df * 1.1 + (dm && df ? 1.4 : 0)) * l.weight
    if (isFlow && l.isForward && (b.free < a.free || (b.free === a.free && dm > 1))) cost += b.free < a.free ? BACKWARD : 1
    if (!isFlow && l.isForward && dm === 0 && b.free < a.free) cost += UPHILL
    for (const s of all) {
      if (dm === 0 && s.main === a.main && (s.free - a.free) * (s.free - b.free) < 0) cost += 2
      if (df === 0 && s.free === a.free && (s.main - a.main) * (s.main - b.main) < 0) cost += 2
    }
  }
  for (let i = 0; i < ends.length; i++)
    for (let j = i + 1; j < ends.length; j++) {
      const [p, q] = [ends[i], ends[j]]
      if (p && q && crosses(p.a, p.b, q.a, q.b)) cost += 2.4
    }
  return cost
}

const keyOf = (at: Map<string, Slot>) => [...at].map(([id, s]) => `${id}:${s.main},${s.free}`).join(' ')

function moves(problem: Problem, at: Map<string, Slot>): Map<string, Slot>[] {
  return problem.ids.flatMap(id => {
    const mine = at.get(id)
    if (!mine) return []
    return Array.from({ length: problem.size }, (_, free) => free).flatMap(free => {
      if (free === mine.free) return []
      const next = new Map(at)
      for (const [other, s] of at) if (s.main === mine.main && s.free === free) next.set(other, { ...s, free: mine.free })
      next.set(id, { main: mine.main, free })
      return [next]
    })
  })
}

function climb(problem: Problem, start: Map<string, Slot>) {
  let best = { at: start, cost: rough(problem, start) }
  for (;;) {
    let next = best
    for (const at of moves(problem, best.at)) {
      const cost = rough(problem, at)
      if (cost < next.cost - 1e-9) next = { at, cost }
    }
    if (next === best) return best
    best = next
  }
}

const startsFor = ({ ids, links }: Problem) => Math.max(3, Math.min(MOST_STARTS, Math.round(START_WORK / (ids.length + links.length))))

function natural({ ids, main, steps, size }: Problem): Map<string, Slot>[] {
  if (!steps) return []
  const at = new Map<string, Slot>()
  for (const id of [...ids].sort((a, b) => (steps.get(a) ?? 0) - (steps.get(b) ?? 0))) {
    const lane = main.get(id) ?? 0
    const isFull = (free: number) => [...at.values()].some(s => s.main === lane && s.free === free)
    let free = steps.get(id) ?? 0
    while (isFull(free)) free++
    if (free >= size) return []
    at.set(id, { main: lane, free })
  }
  return [at]
}

function starts(problem: Problem): Map<string, Slot>[] {
  let seed = 7
  const random = () => {
    seed = (seed * 1103515245 + 12345) % 2147483648
    return seed / 2147483648
  }
  const scattered = Array.from({ length: startsFor(problem) }, (_, n) => {
    const at = new Map<string, Slot>()
    const open = new Map<number, number[]>()
    for (const id of problem.ids) {
      const main = problem.main.get(id) ?? 0
      const free = open.get(main) ?? Array.from({ length: problem.size }, (_, i) => i)
      const [slot = 0] = free.splice(n ? Math.floor(random() * free.length) : 0, 1)
      open.set(main, free)
      at.set(id, { main, free: slot })
    }
    return at
  })
  return [...scattered, ...natural(problem)]
}

function packed(at: Map<string, Slot>): Map<string, Slot> {
  const used = [...new Set([...at.values()].map(s => s.free))].sort((a, b) => a - b)
  return new Map([...at].map(([id, s]) => [id, { main: s.main, free: used.indexOf(s.free) }]))
}

type Scored = { at: Map<string, Slot>; score: number }

function search<T extends { score: number }>(problem: Problem, make: (at: Map<string, Slot>) => T): Map<string, Slot>[] {
  const seen = new Map<string, Scored>()
  const score = (raw: Map<string, Slot>) => {
    const at = packed(raw)
    const key = keyOf(at)
    const known = seen.get(key)
    if (known) return known
    const made = make(at)
    const one = { at, score: made.score + rough(problem, at) * (problem.isFlow ? 5 : 2) }
    seen.set(key, one)
    return one
  }
  const found = starts(problem)
    .map(s => climb(problem, s))
    .sort((a, b) => a.cost - b.cost)
  const distinct = [...new Map(found.map(f => [keyOf(packed(f.at)), f.at])).values()].slice(0, BEST)
  const until = performance.now() + MOST_MS
  let best = least(eager(distinct, score, until))
  let left = Math.max(0, Math.min(MOST_TRIES, Math.round(MOST_WORK / (problem.ids.length + problem.links.length) ** 2)) - distinct.length)
  for (let isBetter = true; isBetter && left > 0; ) {
    isBetter = false
    const near = moves(problem, best.at)
      .map(at => ({ at, cost: rough(problem, at) }))
      .sort((a, b) => a.cost - b.cost)
      .slice(0, NEARBY)
    for (const { at } of near) {
      if (left-- <= 0 || performance.now() > until) break
      const next = score(at)
      if (next.score >= best.score - 1) continue
      best = next
      isBetter = true
      break
    }
  }
  return [...seen.values()]
    .sort((a, b) => a.score - b.score)
    .slice(0, FINALS)
    .map(s => s.at)
}

function eager<A, B>(list: A[], make: (one: A) => B, until: number): B[] {
  const out: B[] = []
  for (const one of list) if (!out.length || performance.now() < until) out.push(make(one))
  return out
}

const least = <T extends { score: number }>(list: T[]): T => list.reduce((a, b) => (b.score < a.score ? b : a))

export function layersOf(ids: string[], arrows: { from: string; to: string }[]) {
  const out = new Map(ids.map(id => [id, arrows.filter(a => a.from === id && a.to !== id).map(a => a.to)]))
  const state = new Map<string, 'open' | 'done'>()
  const back = new Set<string>()
  const order: string[] = []
  const visit = (id: string) => {
    state.set(id, 'open')
    for (const to of out.get(id) ?? []) {
      if (state.get(to) === 'open') back.add(`${id}>${to}`)
      else if (!state.has(to)) visit(to)
    }
    state.set(id, 'done')
    order.unshift(id)
  }
  const isEntered = new Set(arrows.filter(a => a.from !== a.to).map(a => a.to))
  for (const id of [...ids.filter(i => !isEntered.has(i)), ...ids]) if (!state.has(id)) visit(id)
  const layer = new Map(ids.map(id => [id, 0]))
  for (const id of order) for (const to of out.get(id) ?? []) if (!back.has(`${id}>${to}`)) layer.set(to, Math.max(layer.get(to) ?? 0, (layer.get(id) ?? 0) + 1))
  return { layer, back }
}

const linksOf = (arrows: Arrow[], back: Set<string>) => arrows.map(a => ({ from: a.from, to: a.to, isForward: !back.has(`${a.from}>${a.to}`), weight: WEIGHT[a.tone] }))

function planOf(drawn: Drawn[], arrows: Arrow[], places: Places, frame: Frame, names: string[]): Plan {
  const nodes: Node[] = drawn.flatMap(({ box, w, h }) => {
    const at = places.get(box.id)
    return at ? [{ id: box.id, ...at, w, h, isDiamond: box.isDecision }] : []
  })
  const spots = [...places.values()]
  const cols = Math.max(...spots.map(s => s.c), frame === 'cols' ? names.length - 1 : 0) + 1
  const rows = Math.max(...spots.map(s => s.r), frame === 'rows' ? names.length - 1 : 0) + 1
  return { nodes, wires: arrows.map(wireOf), cols, rows, frame, names }
}

const isTurned = (frame: Frame, isDown: boolean) => frame === 'rows' || isDown
const placesOf = (at: Map<string, Slot>, turned: boolean): Places => new Map([...at].map(([id, s]) => [id, turned ? { c: s.free, r: s.main } : { c: s.main, r: s.free }]))

function paintBox({ box, name, detail }: Drawn, { x, y, r, b }: Rect) {
  const stroke = box.tone === 'plain' ? INK.gray2 : STROKE[box.tone]
  if (box.isDecision) {
    const [cx, cy] = [(x + r) / 2, (y + b) / 2]
    const shape = `<path d="M${cx} ${y}L${r} ${cy}L${cx} ${b}L${x} ${cy}Z" fill="${INK.card}" stroke="${box.tone === 'plain' ? INK.gray3 : stroke}" stroke-linejoin="round"/>`
    return shape + linesAt(cx, cy + 5 - ((name.length - 1) * FACE.name.line) / 2, name, 'name', 'middle')
  }
  const text = name.length * FACE.name.line + detail.length * FACE.detail.line
  const top = (y + b) / 2 - text / 2
  return (
    rectOf({ x, y, r, b }, { fill: INK.card, stroke, rx: 10 }) +
    linesAt(x + BOX_PAD, top + 14, name, 'name') +
    linesAt(x + BOX_PAD, top + name.length * FACE.name.line + 12, detail, 'detail')
  )
}

function paint(drawn: Drawn[], arrows: Arrow[], solved: Solved): Sheet {
  const panels = solved.panels.map(p => panelOf(p.rect) + (p.name ? textAt(p.at.x, p.at.y, p.name, 'group') : ''))
  const boxes = drawn.map(d => {
    const rect = solved.rects.get(d.box.id)
    return rect ? paintBox(d, rect) : ''
  })
  const lines = arrows.map((a, i) => lineOf(roundPath(solved.lines[i] ?? []), a.tone, { start: a.isBoth, end: true }))
  const labels = arrows.map((a, i) => {
    const at = solved.labels[i]
    const text = balance(a.label, LABEL_MOST, 'label')
    return at ? linesAt((at.rect.x + at.rect.r) / 2, at.rect.y + 11, text, 'label', 'middle', labelInk(a.tone)) : ''
  })
  return { width: solved.width, height: solved.height, marks: [...panels, ...boxes, ...lines, ...labels].join('\n') }
}

function grouped(spec: Spec, frame: 'cols' | 'rows', isFlow: boolean) {
  const drawn = spec.boxes.map(measured)
  const ids = spec.boxes.map(b => b.id)
  const { back, layer } = layersOf(ids, spec.arrows)
  const main = new Map(spec.boxes.map(b => [b.id, b.group]))
  const most = Math.max(...spec.groups.map((_, g) => spec.boxes.filter(b => b.group === g).length))
  const size = isFlow ? Math.max(most, ...[...layer.values()].map(l => l + 2)) : most + (spec.groups.length > 2 && most < 5 ? 1 : 0)
  const problem: Problem = { ids, main, links: linksOf(spec.arrows, back), size, isFlow, ...(isFlow ? { steps: layer } : {}) }
  const names = spec.groups.map(g => g.name)
  const plan = (at: Map<string, Slot>) => planOf(drawn, spec.arrows, placesOf(at, isTurned(frame, false)), frame, names)
  const finals = eager(search(problem, at => draft(plan(at))), at => {
    const solved = solve(plan(at))
    return { solved, score: solved.score + rough(problem, at) * (isFlow ? 5 : 2) }
  }, performance.now() + MOST_MS)
  const { solved, score } = least(finals)
  return { score, sheet: () => paint(drawn, spec.arrows, solved) }
}

function layered(spec: Spec, isDown: boolean) {
  const drawn = spec.boxes.map(measured)
  const ids = spec.boxes.map(b => b.id)
  const { layer, back } = layersOf(ids, spec.arrows)
  const most = Math.max(...[...layer.values()].map(l => [...layer.values()].filter(o => o === l).length))
  const problem: Problem = { ids, main: layer, links: linksOf(spec.arrows, back), size: most + 1, isFlow: false }
  const plan = (at: Map<string, Slot>) => planOf(drawn, spec.arrows, placesOf(at, isDown), 'none', [])
  const solved = least(eager(search(problem, at => draft(plan(at))), at => solve(plan(at)), performance.now() + MOST_MS))
  return { score: solved.score, sheet: () => paint(drawn, spec.arrows, solved) }
}

const better = (a: { score: number; sheet: () => Sheet }, b: { score: number; sheet: () => Sheet }) => (b.score < a.score ? b : a).sheet()

export function drawMap(spec: Spec): Sheet {
  const used = spec.groups.map((g, i) => ({ g, i })).filter(({ i }) => spec.boxes.some(b => b.group === i))
  if (used.length < 2) return better(layered(spec, false), layered(spec, true))
  const tidy: Spec = { ...spec, groups: used.map(u => u.g), boxes: spec.boxes.map(b => ({ ...b, group: used.findIndex(u => u.i === b.group) })) }
  const across = grouped(tidy, 'cols', false)
  const down = grouped(tidy, 'rows', false)
  return better(across, { ...down, score: down.score + TURNED })
}

export const drawStates = (spec: Spec): Sheet => better(layered(spec, false), layered(spec, true))
export const drawSwimlanes = (spec: Spec): Sheet => grouped(spec, 'rows', true).sheet()
export const drawLayers = (spec: Spec): Sheet => grouped(spec, 'rows', false).sheet()

const most = (a: number[], b: number[]) => Array.from({ length: Math.max(a.length, b.length) }, (_, i) => Math.max(a[i] ?? 0, b[i] ?? 0))
const join = (a: Sizes, b: Sizes): Sizes => ({ v: most(a.v, b.v), h: most(a.h, b.h), col: most(a.col, b.col), row: most(a.row, b.row) })

type Side = { boxes: Box[]; arrows: Arrow[]; group: Group }
const arrowKey = (a: Arrow) => `${a.from}>${a.to}`

function toned(mine: Side, other: Side, tone: Tone): Side {
  const boxes = new Set(other.boxes.map(b => b.id))
  const arrows = new Set(other.arrows.map(arrowKey))
  return {
    ...mine,
    boxes: mine.boxes.map(b => ({ ...b, tone: boxes.has(b.id) ? 'plain' : tone })),
    arrows: mine.arrows.map(a => ({ ...a, tone: a.tone === 'dashed' ? a.tone : arrows.has(arrowKey(a)) ? 'plain' : tone })),
  }
}

function sidesOf(spec: Spec): { sides: Side[]; legend: Legend[] } {
  const raw = spec.groups.map((group, g) => ({ group, boxes: spec.boxes.filter(b => b.group === g), arrows: spec.arrows.filter(a => a.group === g) }))
  const [before, after] = raw
  if (!before || !after) return { sides: raw, legend: [] }
  const shared = before.boxes.filter(b => after.boxes.some(o => o.id === b.id)).length
  if (shared * 2 < Math.min(before.boxes.length, after.boxes.length)) return { sides: raw, legend: [] }
  const sides = [toned(before, after, 'gone'), toned(after, before, 'accent')]
  const has = (tone: Tone) => sides.some(s => [...s.boxes, ...s.arrows].some(m => m.tone === tone))
  const legend: Legend[] = [...(has('gone') ? [{ tone: 'gone' as const, text: `only in ${before.group.name}` }] : []), ...(has('accent') ? [{ tone: 'accent' as const, text: `only in ${after.group.name}` }] : [])]
  return { sides, legend }
}

const SIDE_GAP = 28
const SIDE_EDGE = 24

export function drawCompare(spec: Spec): { sheet: Sheet; legend: Legend[] } {
  const { sides, legend } = sidesOf(spec)
  const union = [...new Map([...sides].reverse().flatMap(s => s.boxes.map(b => [b.id, b] as const))).values()]
  const arrows = [...new Map(sides.flatMap(s => s.arrows.map(a => [arrowKey(a), a] as const))).values()]
  const ids = union.map(b => b.id)
  const { layer, back } = layersOf(ids, arrows)
  const count = Math.max(...[...layer.values()].map(l => [...layer.values()].filter(o => o === l).length))
  const problem: Problem = { ids, main: layer, links: linksOf(arrows, back), size: count + 1, isFlow: false }
  const copies = sides.flatMap(s => s.boxes.map(measured))
  const sizesOf = new Map(
    ids.map(id => {
      const mine = copies.filter(d => d.box.id === id)
      return [id, { w: Math.max(...mine.map(d => d.w)), h: Math.max(...mine.map(d => d.h)) }]
    }),
  )
  const arranged = (isDown: boolean) => {
    const plans = (at: Map<string, Slot>) => {
      const places = placesOf(at, isDown)
      const spots = [...places.values()]
      const [cols, rows] = [Math.max(...spots.map(s => s.c)) + 1, Math.max(...spots.map(s => s.r)) + 1]
      return sides.map(side => {
        const drawn = side.boxes.map(b => ({ ...measured(b), w: sizesOf.get(b.id)?.w ?? 0, h: sizesOf.get(b.id)?.h ?? 0 }))
        const mine: Places = new Map([...places].filter(([id]) => side.boxes.some(b => b.id === id)))
        return { side, drawn, plan: { ...planOf(drawn, side.arrows, mine, 'sheet', [side.group.name]), cols, rows } }
      })
    }
    const weigh = (at: Map<string, Slot>, isFinal: boolean) => {
      const made = plans(at).map(p => (isFinal ? solve(p.plan) : draft(p.plan)))
      const across = made.reduce((n, m) => n + m.width, SIDE_GAP)
      const down = made.reduce((n, m) => n + m.height, SIDE_GAP)
      const big = Math.max(0, Math.min(Math.max(across / WIDEST, Math.max(...made.map(m => m.height)) / 1000), Math.max(Math.max(...made.map(m => m.width)) / WIDEST, down / 1000)) - 0.75)
      return { score: made.reduce((n, m) => n + m.score, 0) + big * 400 }
    }
    const best = least(eager(search(problem, at => weigh(at, false)), at => ({ at, ...weigh(at, true) }), performance.now() + MOST_MS))
    return { score: best.score, plans: plans(best.at) }
  }
  const [flat, tall] = [arranged(false), arranged(true)]
  const { plans } = tall.score < flat.score ? tall : flat
  const first = plans.map(p => solve(p.plan).sizes)
  const sizes = first.reduce(join)
  const painted = plans.map(({ side, drawn, plan }) => ({ side, sheet: paint(drawn, side.arrows, solve(plan, sizes)) }))
  return { sheet: together(painted), legend }
}

function together(painted: { side: Side; sheet: Sheet }[]): Sheet {
  const width = Math.max(...painted.map(p => p.sheet.width))
  const notes = painted.map(p => wrap(p.side.group.note, width - 8, 'note'))
  const note = Math.max(...notes.map(n => n.length)) * FACE.note.line
  const height = Math.max(...painted.map(p => p.sheet.height)) + (note ? note + 12 : 0)
  const across = { w: 2 * width + SIDE_GAP, h: height }
  const down = { w: width, h: 2 * height + SIDE_GAP }
  const isDown = Math.max(down.w / WIDEST, down.h / 1000) < Math.max(across.w / WIDEST, across.h / 1000) * 0.8
  const marks = painted.map(({ sheet }, i) => {
    const [x, y] = isDown ? [SIDE_EDGE, i * (height + SIDE_GAP)] : [SIDE_EDGE + i * (width + SIDE_GAP), 0]
    return `<g transform="translate(${x} ${y})">${sheet.marks}${linesAt(4, sheet.height + 22, notes[i] ?? [], 'note')}</g>`
  })
  const size = isDown ? down : across
  return { width: size.w + 2 * SIDE_EDGE, height: size.h, marks: marks.join('\n') }
}
