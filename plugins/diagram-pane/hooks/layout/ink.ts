import type { Legend, Tone } from './spec.ts'

export type Rect = { x: number; y: number; r: number; b: number }
export type Point = { x: number; y: number }
export type Anchor = 'start' | 'middle' | 'end'

export const INK = {
  well: '#151517',
  sheet: '#1e1e21',
  card: '#27272b',
  gray1: '#2b2b2f',
  gray2: '#38383d',
  gray3: '#4b4b52',
  gray5: '#8d8d96',
  gray7: '#a6a6af',
  gray8: '#d0d0d6',
  text: '#f3f3f5',
  blue: '#7fb0f5',
  red: '#f0757f',
} as const

const SANS = [
  32, 40, 46, 84, 64, 95, 78, 27, 39, 39, 50, 84, 32, 36, 32, 34, 64, 64, 64, 64, 64, 64, 64, 64, 64, 64, 34, 34, 84, 84, 84, 53, 100, 68, 69, 70, 77, 63, 58, 77, 75, 29, 29, 66, 56, 86, 75, 79, 60, 79, 69, 63, 61, 73, 68, 99, 69, 61, 69, 39, 34, 39, 84, 50, 50, 61, 63, 55, 63, 62, 35, 63, 63, 28, 28, 58, 28, 97, 63, 61, 63, 63, 41, 52, 39, 63, 59, 82, 59, 59, 52, 64, 34, 64, 84,
]
const BOLD = [
  35, 46, 52, 84, 70, 100, 87, 31, 46, 46, 52, 84, 38, 42, 38, 37, 70, 70, 70, 70, 70, 70, 70, 70, 70, 70, 40, 40, 84, 84, 84, 58, 100, 77, 76, 73, 83, 68, 68, 82, 84, 37, 37, 77, 64, 100, 84, 85, 73, 85, 77, 72, 68, 81, 77, 110, 77, 72, 73, 46, 37, 46, 84, 50, 50, 67, 72, 59, 72, 68, 44, 72, 71, 34, 34, 67, 34, 104, 71, 69, 72, 72, 49, 60, 48, 71, 65, 92, 65, 65, 58, 71, 37, 71, 84,
]
const WIDE = 100

type Face = { family: string; size: number; weight: number; fill: string; line: number; widths: number[] | undefined }
const SANS_FAMILY = 'DejaVu Sans, sans-serif'
const MONO_FAMILY = 'JetBrains Mono, monospace'
const MONO = 60

export const FACE = {
  title: { family: SANS_FAMILY, size: 18, weight: 600, fill: INK.text, line: 24, widths: BOLD },
  subtitle: { family: SANS_FAMILY, size: 12.5, weight: 400, fill: INK.gray7, line: 18, widths: SANS },
  group: { family: SANS_FAMILY, size: 12.5, weight: 600, fill: INK.gray7, line: 16, widths: BOLD },
  name: { family: SANS_FAMILY, size: 14, weight: 600, fill: INK.text, line: 18, widths: BOLD },
  note: { family: SANS_FAMILY, size: 12.5, weight: 400, fill: INK.gray8, line: 17, widths: SANS },
  detail: { family: MONO_FAMILY, size: 12, weight: 400, fill: INK.gray7, line: 16, widths: undefined },
  label: { family: MONO_FAMILY, size: 12, weight: 400, fill: INK.gray8, line: 15, widths: undefined },
} satisfies Record<string, Face>
export type FaceName = keyof typeof FACE

export function widthOf(text: string, face: FaceName) {
  const { size, widths } = FACE[face]
  let sum = 0
  for (const char of text) {
    const code = char.codePointAt(0) ?? 0
    sum += code > 0x2e7f ? WIDE : widths ? (widths[code - 32] ?? WIDE) : MONO
  }
  return (sum * size) / 100
}

export const widest = (lines: string[], face: FaceName) => Math.max(0, ...lines.map(l => widthOf(l, face)))

function split(word: string, most: number, face: FaceName) {
  const out: string[] = []
  let line = ''
  for (const char of word) {
    if (line && widthOf(line + char, face) > most) {
      out.push(line)
      line = ''
    }
    line += char
  }
  return line ? [...out, line] : out
}

export function wrap(text: string, most: number, face: FaceName): string[] {
  const lines: string[] = []
  let line = ''
  for (const word of text.split(/\s+/).filter(Boolean)) {
    const next = line ? `${line} ${word}` : word
    if (widthOf(next, face) <= most) {
      line = next
      continue
    }
    if (line) lines.push(line)
    const pieces = split(word, most, face)
    line = pieces.pop() ?? ''
    lines.push(...pieces)
  }
  return line ? [...lines, line] : lines
}

export function balance(text: string, most: number, face: FaceName): string[] {
  const lines = wrap(text, most, face)
  if (lines.length < 2) return lines
  let low = Math.min(most, Math.max(most / 2, widest(text.split(/\s+/), face)))
  let high = most
  while (high - low > 4) {
    const middle = (low + high) / 2
    if (wrap(text, middle, face).length > lines.length) low = middle
    else high = middle
  }
  return wrap(text, high, face)
}

const ESCAPES: Record<string, string> = { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;', '=': '&#61;' }
const isControl = (char: string) => (char.codePointAt(0) ?? 0) < 32
export const escaped = (text: string) => [...text].map(c => (isControl(c) ? ' ' : (ESCAPES[c] ?? c))).join('')

export const num = (n: number) => String(Math.round(n * 10) / 10)

export const STROKE: Record<Tone, string> = { plain: INK.gray5, dashed: INK.gray5, accent: INK.blue, gone: INK.red }
const TEXT: Record<Tone, string | undefined> = { plain: undefined, dashed: undefined, accent: INK.blue, gone: INK.red }
const isBroken = (tone: Tone) => tone === 'dashed'

export function textAt(x: number, y: number, text: string, face: FaceName, anchor: Anchor = 'start', fill?: string) {
  const { family, size, weight, fill: own } = FACE[face]
  const place = anchor === 'start' ? '' : ` text-anchor="${anchor}"`
  return `<text x="${num(x)}" y="${num(y)}" font-family="${family}" font-size="${size}" font-weight="${weight}" fill="${fill ?? own}"${place}>${escaped(text)}</text>`
}

export const linesAt = (x: number, y: number, lines: string[], face: FaceName, anchor: Anchor = 'start', fill?: string) =>
  lines.map((text, i) => textAt(x, y + i * FACE[face].line, text, face, anchor, fill)).join('')

export const labelInk = (tone: Tone) => TEXT[tone]

export const rectOf = ({ x, y, r, b }: Rect, look: { fill: string; stroke?: string; rx?: number; isDashed?: boolean }) =>
  `<rect x="${num(x)}" y="${num(y)}" width="${num(r - x)}" height="${num(b - y)}" rx="${look.rx ?? 0}" fill="${look.fill}"${look.stroke ? ` stroke="${look.stroke}"` : ''}${look.isDashed ? ' stroke-dasharray="5 4"' : ''}/>`

export const panelOf = (rect: Rect) => rectOf(rect, { fill: INK.sheet, stroke: INK.gray1, rx: 14 })

export function lineOf(path: string, tone: Tone, ends: { start?: boolean; end?: boolean } = { end: true }) {
  const marks = `${ends.start ? ` marker-start="url(#${tone})"` : ''}${ends.end ? ` marker-end="url(#${tone})"` : ''}`
  return `<path d="${path}" fill="none" stroke="${STROKE[tone]}" stroke-width="${tone === 'accent' ? 1.8 : 1.4}"${isBroken(tone) ? ' stroke-dasharray="5 4"' : ''}${marks}/>`
}

const CORNER = 7

export function roundPath(points: Point[]) {
  const [first, ...rest] = points
  if (!first) return ''
  let path = `M${num(first.x)} ${num(first.y)}`
  let from = first
  rest.forEach((p, i) => {
    const next = rest[i + 1]
    if (!next) {
      path += `L${num(p.x)} ${num(p.y)}`
      return
    }
    const before = Math.hypot(p.x - from.x, p.y - from.y)
    const after = Math.hypot(next.x - p.x, next.y - p.y)
    const cut = Math.min(CORNER, before / 2, after / 2)
    const toward = (q: Point, length: number) => ({ x: p.x + ((q.x - p.x) * cut) / (length || 1), y: p.y + ((q.y - p.y) * cut) / (length || 1) })
    const a = toward(from, before)
    const b = toward(next, after)
    path += `L${num(a.x)} ${num(a.y)}Q${num(p.x)} ${num(p.y)} ${num(b.x)} ${num(b.y)}`
    from = p
  })
  return path
}

const marker = (tone: Tone) =>
  `<marker id="${tone}" viewBox="0 0 10 10" refX="9" refY="5" markerWidth="7" markerHeight="7" orient="auto-start-reverse"><path d="M0 0L10 5L0 10z" fill="${STROKE[tone]}"/></marker>`

export type Sheet = { width: number; height: number; marks: string }
type Page = { title: string; subtitle: string; legend: Legend[] }

const EDGE = 24
const TITLE_X = 40
const LEAST_WIDTH = 460

export function pageOf(page: Page, body: Sheet) {
  const title = page.title ? wrap(page.title, Math.max(body.width - 2 * TITLE_X, 560), 'title') : []
  const subtitle = page.subtitle ? wrap(page.subtitle, Math.max(body.width - 2 * TITLE_X, 560), 'subtitle') : []
  const top = 16 + title.length * FACE.title.line + subtitle.length * FACE.subtitle.line + (title.length + subtitle.length ? 22 : 0)
  const keys = page.legend.reduce((at, l) => at + 32 + widthOf(l.text, 'label') + 24, TITLE_X)
  const width = Math.ceil(Math.max(LEAST_WIDTH, body.width, keys, widest(title, 'title') + 2 * TITLE_X, widest(subtitle, 'subtitle') + 2 * TITLE_X))
  const height = Math.ceil(top + body.height + (page.legend.length ? 30 : 0) + (EDGE - 8))
  const shift = Math.max(0, (width - body.width) / 2)
  let x = TITLE_X
  const legend = page.legend.map(({ tone, text }) => {
    const y = height - 24
    const drawn = lineOf(`M${num(x)} ${y}h24`, tone, {}) + textAt(x + 32, y + 4, text, 'label')
    x += 32 + widthOf(text, 'label') + 24
    return drawn
  })
  return [
    `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ${width} ${height}" width="${width}" height="${height}">`,
    `<defs>${(['plain', 'dashed', 'accent', 'gone'] as const).map(marker).join('')}</defs>`,
    `<rect width="${width}" height="${height}" fill="${INK.well}"/>`,
    linesAt(TITLE_X, 38, title, 'title'),
    linesAt(TITLE_X, 38 + title.length * FACE.title.line - 2, subtitle, 'subtitle'),
    `<g transform="translate(${num(shift)} ${top})">${body.marks}</g>`,
    ...legend,
    '</svg>',
  ].join('\n')
}
