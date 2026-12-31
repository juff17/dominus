import { type InlineRow, RowKind, type SplitRow } from './diffrows.ts'

type Row = SplitRow | InlineRow
export type Block = { from: number; to: number }

const PER_BLOCK = 40
export const SHORT_ROWS = 200
const LINE_PX = 20
const HUNK_PX = 24
const GAP_PX = 26
const TAB_COLS = 8

export const blockAt = (row: number): number => Math.floor(row / PER_BLOCK)
export const blocksOf = (rows: number): Block[] => Array.from({ length: Math.ceil(rows / PER_BLOCK) }, (_, k) => ({ from: k * PER_BLOCK, to: Math.min(rows, (k + 1) * PER_BLOCK) }))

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

export function guessHeight(rows: readonly Row[], { from, to }: Block, cols: number): number {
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

export const blockText = (rows: readonly Row[], { from, to }: Block): string => rows.slice(from, to).flatMap(textOf).join('\n')
