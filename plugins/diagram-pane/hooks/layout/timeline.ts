import { balance, FACE, INK, labelInk, num, rectOf, type Sheet, STROKE, textAt, linesAt, widest, widthOf } from './ink.ts'
import type { Moment, Span, Spec } from './spec.ts'

const EDGE = 24
const TEXT_MOST = 148
const GAP = 24
const LEAST = 112
const BAR = 24
const BAR_ROW = 34

type Stop = { moment: Moment; name: string[]; details: string[]; w: number; x: number; isLow: boolean }

function stopsOf(moments: Moment[]): Stop[] {
  let x = EDGE
  return moments.map(moment => {
    const name = balance(moment.name, TEXT_MOST, 'name')
    const details = moment.details.flatMap(d => balance(d, TEXT_MOST, 'note'))
    const w = Math.max(LEAST - GAP, widest(name, 'name'), widest(details, 'note'), widthOf(moment.at, 'detail'))
    const stop = { moment, name, details, w, x: x + w / 2, isLow: false }
    x += w + GAP
    return stop
  })
}

function rowsOf(spans: Span[], reach: (s: Span) => [number, number]) {
  const ends: number[] = []
  return spans.map(span => {
    const [from, to] = reach(span)
    const free = ends.findIndex(end => end + 12 <= from)
    const row = free < 0 ? ends.length : free
    ends[row] = to
    return { span, row }
  })
}

const CLOCK = /^(\d{1,2}):(\d{2})(?::(\d{2}))?$/
const DAY = /^\d{4}-\d{2}-\d{2}$/
const MOST_WIDE = 1300

function whenOf(at: string) {
  const clock = CLOCK.exec(at)
  if (clock) return Number(clock[1]) * 60 + Number(clock[2]) + Number(clock[3] ?? 0) / 60
  return DAY.test(at) ? Date.parse(at) / 60_000 : Number.NaN
}

function toScale(stops: Stop[]): Stop[] | undefined {
  if (stops.length < 3) return undefined
  const when = stops.map(s => whenOf(s.moment.at))
  let scale = 0
  for (let i = 1; i < stops.length; i++) {
    const [a, b, c] = [stops[i - 2], stops[i - 1], stops[i]]
    const near = (when[i] ?? 0) - (when[i - 1] ?? 0)
    if (!b || !c || !(near > 0)) return undefined
    scale = Math.max(scale, 20 / near, a ? ((a.w + c.w) / 2 + GAP) / ((when[i] ?? 0) - (when[i - 2] ?? 0)) : 0)
  }
  const first = stops[0]
  const start = Math.max(first ? first.w / 2 : 0, (stops[1]?.w ?? 0) / 2 - ((when[1] ?? 0) - (when[0] ?? 0)) * scale) + EDGE
  const placed = stops.map((s, i) => ({ ...s, x: start + ((when[i] ?? 0) - (when[0] ?? 0)) * scale, isLow: i % 2 === 1 }))
  return (placed.at(-1)?.x ?? 0) > MOST_WIDE ? undefined : placed
}

const textOf = (s: Stop) => s.name.length * FACE.name.line + FACE.detail.line + s.details.length * FACE.note.line
const STEM = 20

function drawStop({ moment, name, details, x, isLow }: Stop, axis: number, isSplit: boolean) {
  const ink = moment.tone === 'accent' ? labelInk('accent') : undefined
  const isNext = moment.tone === 'dashed'
  const dot = `<circle cx="${num(x)}" cy="${axis}" r="7" fill="${isNext ? INK.well : STROKE[moment.tone]}"${isNext ? ` stroke="${INK.gray5}" stroke-width="2"` : ''}/>`
  if (!isSplit) return dot + linesAt(x, axis - 26 - name.length * FACE.name.line, name, 'name', 'middle', ink) + textAt(x, axis - 17, moment.at, 'detail', 'middle', ink) + linesAt(x, axis + 28, details, 'note', 'middle')
  const top = isLow ? axis + STEM + 4 : axis - STEM - 4 - textOf({ moment, name, details, x, isLow, w: 0 })
  const stem = `<path d="M${num(x)} ${isLow ? axis + 7 : axis - 7}V${isLow ? axis + STEM : axis - STEM}" fill="none" stroke="${INK.gray3}"/>`
  const under = top + name.length * FACE.name.line
  return stem + dot + linesAt(x, top + 14, name, 'name', 'middle', ink) + textAt(x, under + 12, moment.at, 'detail', 'middle', ink) + linesAt(x, under + FACE.detail.line + 13, details, 'note', 'middle')
}

export function drawTimeline(spec: Spec): Sheet {
  const even = stopsOf(spec.moments)
  const scaled = toScale(even)
  const stops = scaled ?? even
  const room = (isLow: boolean) => Math.max(0, ...stops.filter(s => s.isLow === isLow).map(textOf))
  const axis = scaled ? room(false) + STEM + 8 : Math.max(...stops.map(s => s.name.length)) * FACE.name.line + 40
  const under = axis + (scaled ? STEM + room(true) + 22 : 32 + Math.max(...stops.map(s => s.details.length)) * FACE.note.line)
  const at = (i: number) => stops[i]?.x ?? 0
  const isWide = (s: Span) => widthOf(s.label, 'label') + 24 <= at(s.to) - at(s.from)
  const reach = (s: Span): [number, number] => [at(s.from), isWide(s) ? at(s.to) : at(s.to) + 8 + widthOf(s.label, 'label')]
  const sorted = [...spec.spans].sort((a, b) => a.from - b.from || b.to - a.to)
  const rows = rowsOf(sorted, reach)
  const width = Math.max(...stops.map(s => s.x + s.w / 2), ...sorted.map(s => reach(s)[1])) + EDGE
  const marks = [`<path d="M${EDGE} ${axis}H${num(width - EDGE)}" fill="none" stroke="${INK.gray3}" stroke-width="2"/>`, ...stops.map(s => drawStop(s, axis, scaled !== undefined))]
  for (const { span, row } of rows) {
    const [x, r] = [at(span.from), at(span.to)]
    const y = under + row * BAR_ROW
    marks.push(rectOf({ x, y, r, b: y + BAR }, { fill: INK.card, stroke: span.tone === 'plain' ? INK.gray5 : STROKE[span.tone], rx: 12, isDashed: span.tone === 'dashed' }))
    marks.push(textAt(isWide(span) ? (x + r) / 2 : r + 8, y + 16, span.label, 'label', isWide(span) ? 'middle' : 'start', labelInk(span.tone)))
  }
  const count = Math.max(0, ...rows.map(r => r.row + 1))
  return { width, height: under + count * BAR_ROW + (count ? 0 : 4), marks: marks.join('\n') }
}
