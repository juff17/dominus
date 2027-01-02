import { balance, FACE, INK, labelInk, lineOf, linesAt, num, type Rect, rectOf, type Sheet, textAt, widest, widthOf } from './ink.ts'
import type { Arrow, Box, Spec, Tone } from './spec.ts'

type Actor = { box: Box; name: string[]; detail: string[]; w: number; x: number }
type Message = { arrow: Arrow; from: number; to: number; lines: string[]; w: number; h: number; y: number; depth: number }
type Title = { text: string; y: number; depth: number }
type Frame = { top: number; bottom: number; depth: number; titles: Title[] }

const EDGE = 24
const HEAD_MOST = 150
const LABEL_MOST = 190
const LOOP = 30
const INSET = 10
const FRAME_ROOM = 22
const MOST_TITLE = 260

function actorsOf(boxes: Box[]): Actor[] {
  return boxes.map(box => {
    const name = balance(box.name, HEAD_MOST, 'name')
    const detail = balance(box.detail, HEAD_MOST + 10, 'detail')
    return { box, name, detail, w: Math.max(96, widest(name, 'name') + 28, widest(detail, 'detail') + 24), x: 0 }
  })
}

function spread(actors: Actor[], messages: Message[], frames: Frame[]) {
  const depth = Math.max(0, ...frames.map(f => f.depth + 1))
  const gaps = actors.slice(1).map((a, i) => ((actors[i]?.w ?? 0) + a.w) / 2 + 26)
  const titles = Math.max(0, ...frames.flatMap(f => f.titles.map(t => widthOf(t.text, 'group') + 26)))
  if (gaps.length) gaps[0] = Math.max(gaps[0] ?? 0, Math.min(titles, MOST_TITLE))
  const wants = messages.map(m => ({ low: Math.min(m.from, m.to), high: Math.max(m.from, m.to), need: m.w + 34 })).sort((a, b) => a.high - a.low - (b.high - b.low))
  for (const { low, high, need } of wants) {
    if (low === high) {
      if (high < gaps.length) gaps[high] = Math.max(gaps[high] ?? 0, need + LOOP + 4)
      continue
    }
    const at = Math.max(...gaps.slice(low, high))
    if (at < need) gaps[low] = Math.max(gaps[low] ?? 0, high - low === 1 ? need : Math.min(need, (gaps[low] ?? 0) + 40))
  }
  const last = actors.length - 1
  const tail = Math.max(0, ...messages.filter(m => m.from === last && m.to === last).map(m => m.w + LOOP + 14))
  let x = EDGE + depth * INSET + (depth ? 14 : 0) + (actors[0]?.w ?? 0) / 2
  actors.forEach((a, i) => {
    a.x = x
    x += gaps[i] ?? 0
  })
  return (actors.at(-1)?.x ?? 0) + Math.max((actors.at(-1)?.w ?? 0) / 2, tail) + depth * INSET + (depth ? 14 : 0) + EDGE
}

function stack(spec: Spec, actors: Actor[], top: number) {
  const index = new Map(actors.map((a, i) => [a.box.id, i]))
  const messages: Message[] = []
  const frames: Frame[] = []
  const open: Frame[] = []
  let y = top
  const note = (frame: Frame, text: string) => {
    frame.titles.push({ text, y, depth: frame.depth })
    y += FRAME_ROOM
  }
  const close = () => {
    const frame = open.pop()
    if (!frame) return
    y += 16
    frame.bottom = y
    y += 8
  }
  for (const step of spec.steps) {
    if (step.kind === 'open') {
      y += 20
      const frame = { top: y, bottom: 0, depth: open.length, titles: [] }
      open.push(frame)
      frames.push(frame)
      note(frame, step.text)
    } else if (step.kind === 'else') {
      const frame = open.at(-1)
      if (!frame) continue
      y += 18
      note(frame, step.text)
    } else if (step.kind === 'close') close()
    else {
      const { arrow } = step
      const [from = 0, to = 0] = [index.get(arrow.from), index.get(arrow.to)]
      const lines = balance(arrow.label, LABEL_MOST, 'label')
      const h = lines.length * FACE.label.line
      const isSelf = from === to
      y += isSelf ? 20 : Math.max(16, h + 20)
      messages.push({ arrow, from, to, lines, w: widest(lines, 'label'), h, y, depth: open.length })
      if (isSelf) y += Math.max(20, h)
    }
  }
  while (open.length) close()
  return { messages, frames, bottom: y + 18 }
}

const masked = (rect: Rect, fill: string) => rectOf({ x: rect.x - 4, y: rect.y, r: rect.r + 4, b: rect.b }, { fill })

function drawMessage(m: Message, actors: Actor[], fill: string) {
  const [a, b] = [actors[m.from]?.x ?? 0, actors[m.to]?.x ?? 0]
  const tone: Tone = m.arrow.tone
  const ink = labelInk(tone)
  if (m.from === m.to) return lineOf(`M${num(a)} ${m.y}h${LOOP}v20h${2 - LOOP}`, tone) + linesAt(a + LOOP + 8, m.y + 14 - ((m.lines.length - 1) * FACE.label.line) / 2, m.lines, 'label', 'start', ink)
  const way = Math.sign(b - a)
  const passed = actors.slice(Math.min(m.from, m.to), Math.max(m.from, m.to) + 1).map(p => p.x)
  const gaps = passed.slice(1).map((x, i) => ({ x: (x + (passed[i] ?? 0)) / 2, room: x - (passed[i] ?? 0) }))
  const near = (way > 0 ? gaps : gaps.reverse()).find(g => g.room >= m.w + 16)
  const middle = near?.x ?? (a + b) / 2
  const top = m.y - 7 - (m.lines.length - 1) * FACE.label.line
  const line = lineOf(`M${num(a + (m.arrow.isBoth ? 2 * way : 0))} ${m.y}H${num(b - 2 * way)}`, tone, { start: m.arrow.isBoth, end: true })
  const mask = near || !m.lines.length ? '' : masked({ x: middle - m.w / 2, y: top - 11, r: middle + m.w / 2, b: m.y - 3 }, fill)
  return line + mask + linesAt(middle, top, m.lines, 'label', 'middle', ink)
}

export function drawSequence(spec: Spec): Sheet {
  const actors = actorsOf(spec.boxes)
  const head = 20 + Math.max(...actors.map(a => a.name.length * FACE.name.line + a.detail.length * FACE.detail.line))
  const { messages, frames, bottom } = stack(spec, actors, head + 14)
  const width = spread(actors, messages, frames)
  const fillAt = (d: number) => (d ? INK.sheet : INK.well)
  const panels = frames.map(f => rectOf({ x: EDGE + f.depth * INSET, y: f.top, r: width - EDGE - f.depth * INSET, b: f.bottom }, { fill: INK.sheet, stroke: f.depth ? INK.gray2 : INK.gray1, rx: 12 }))
  const rules = frames.flatMap(f => f.titles.slice(1).map(t => `<path d="M${EDGE + f.depth * INSET} ${t.y - 4}H${num(width - EDGE - f.depth * INSET)}" fill="none" stroke="${INK.gray2}" stroke-dasharray="5 4"/>`))
  const lives = actors.map(a => `<path d="M${num(a.x)} ${head}V${num(bottom)}" fill="none" stroke="${INK.gray2}" stroke-dasharray="3 4"/>`)
  const titles = frames.flatMap(f =>
    f.titles.map(t => {
      const w = widthOf(t.text, 'group')
      const gap = actors.find((a, i) => (actors[i + 1]?.x ?? width - EDGE) - a.x > w + 24)
      const edge = EDGE + f.depth * INSET + 14
      const isClear = edge + w + 8 < (actors[0]?.x ?? 0)
      const x = isClear || !gap ? edge : gap.x + 12
      return (isClear || gap ? '' : masked({ x, y: t.y + 2, r: x + w, b: t.y + 22 }, INK.sheet)) + textAt(x, t.y + 17, t.text, 'group', 'start', INK.gray8)
    }),
  )
  const heads = actors.map(({ box, name, detail, w, x }) => {
    const text = name.length * FACE.name.line + detail.length * FACE.detail.line
    const y = (head - text) / 2
    return rectOf({ x: x - w / 2, y: 0, r: x + w / 2, b: head }, { fill: INK.card, stroke: box.tone === 'accent' ? INK.blue : INK.gray2, rx: 10 }) + linesAt(x, y + 14, name, 'name', 'middle') + linesAt(x, y + name.length * FACE.name.line + 12, detail, 'detail', 'middle')
  })
  return { width, height: bottom, marks: [...panels, ...rules, ...lives, ...titles, ...heads, ...messages.map(m => drawMessage(m, actors, fillAt(m.depth)))].join('\n') }
}
