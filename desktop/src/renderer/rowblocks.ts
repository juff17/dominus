import { type InlineRow, RowKind, type SplitRow, changeStarts } from './diffrows.ts'

type Row = SplitRow | InlineRow
export type Span = { from: number; to: number }
export type Block = Span & { key: string }

const OLD_PER_BLOCK = 40
const MOST_PER_BLOCK = 60
export const SHORT_ROWS = 200
const LINE_PX = 20
const HUNK_PX = 24
const GAP_PX = 26
const TAB_COLS = 8

function oldLine(r: Row): number | null {
  if (r.kind === RowKind.Line) return r.line.o
  return r.kind === RowKind.Pair ? (r.left?.num ?? null) : null
}

export function blocksOf(rows: readonly Row[]): { keys: string[]; blocks: Block[] } {
  const keys: string[] = []
  const blocks: Block[] = []
  let old = 0
  let added = 0
  let group = -1
  let part = 0
  rows.forEach((r, i) => {
    const o = oldLine(r)
    if (o !== null) {
      old = o
      added = 0
      keys.push(`${o}`)
    } else keys.push(r.kind === RowKind.Hunk || r.kind === RowKind.Gap ? `${r.kind}${old}` : `${old}+${++added}`)
    const last = blocks.at(-1)
    const now = Math.floor(old / OLD_PER_BLOCK)
    if (last && now === group && last.to - last.from < MOST_PER_BLOCK) {
      last.to = i + 1
      return
    }
    part = now === group ? part + 1 : 0
    group = now
    blocks.push({ key: `${group}/${part}`, from: i, to: i + 1 })
  })
  return { keys, blocks }
}

function linesOf(text: string, cols: number): number {
  if (!cols) return 1
  let width = text.length
  for (let i = text.indexOf('\t'); i >= 0; i = text.indexOf('\t', i + 1)) width += TAB_COLS - 1
  return Math.max(1, Math.ceil(width / cols))
}

function heightOf(r: Row, cols: number): number {
  if (r.kind === RowKind.Hunk) return HUNK_PX
  if (r.kind === RowKind.Gap) return GAP_PX
  if (r.kind === RowKind.Line) return LINE_PX * linesOf(r.line.text, cols)
  return LINE_PX * Math.max(linesOf(r.left?.text ?? '', cols), linesOf(r.right?.text ?? '', cols))
}

export function guessHeight(rows: readonly Row[], { from, to }: Span, cols: number): number {
  let px = 0
  for (let i = from; i < to; i++) px += heightOf(rows[i], cols)
  return px
}

export const gapText = (count: number, canOpen: boolean): string => `⋯ ${canOpen ? 'Show ' : ''}${count} unchanged ${count === 1 ? 'line' : 'lines'}`

function textOf(r: Row): string[] {
  if (r.kind === RowKind.Line) return [r.line.text]
  if (r.kind === RowKind.Hunk) return [r.text]
  if (r.kind === RowKind.Gap) return []
  return [r.left, r.right].flatMap(s => (s ? [s.text] : []))
}

export const blockText = (rows: readonly Row[], { from, to }: Span): string => rows.slice(from, to).flatMap(textOf).join('\n')

export type Start = { row: number; place: number }

function placeOf(rows: readonly Row[], row: number): number {
  const own = oldLine(rows[row])
  if (own !== null) return own
  for (let i = row - 1; i >= 0; i--) {
    const before = oldLine(rows[i])
    if (before !== null) return before + 0.5
  }
  return 0.5
}

export const startsOf = (rows: readonly Row[]): Start[] => changeStarts(rows).map(row => ({ row, place: placeOf(rows, row) }))

export function nextStart(starts: readonly Start[], from: number | null, dir: 1 | -1): Start | undefined {
  if (from === null) return starts.at(dir === 1 ? 0 : -1)
  return dir === 1 ? starts.find(s => s.place > from) : starts.findLast(s => s.place < from)
}
