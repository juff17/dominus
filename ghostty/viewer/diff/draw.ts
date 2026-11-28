// Draws the Diff mode: the mode header, the repo's path, the summary card,
// the file list with any open file's diff, and the status row. frame()
// reads nothing but what it's given, so a test can draw any state.

import { tilde } from '../../core/paths.ts'
import { t } from '../../core/text.ts'
import { keyHints as hint } from '../../tui/chrome.ts'
import { frameBottom, frameRow, frameTop, spanWidth } from '../../tui/controls.ts'
import { BOLD, P, type Span, width as cells, fg } from '../../tui/term.ts'
import { fit } from '../../tui/text.ts'
import { type BodyRow, type DiffFile, addShare, bodyRows, cardSize, changeWords, clampScroll, followCursor } from './diff.ts'
import { C, diffRow, fileRow, scaleOf } from './diff-rows.ts'
import type { DiffState } from './effects.ts'

// Rows besides the file list: the mode header, the path row and the summary
// card above, the status row below. TOP is the list's first row.
export const TOP = 7
export const CHROME_ROWS = 7

export const bodyHeight = (rows: number): number => Math.max(1, rows - CHROME_ROWS)

// What a frame showed, which a click is matched against: a refresh replaces
// s.files and only draws once git has read the open diff, so in between the
// live rows aren't the ones on screen.
export type Shown = { rows: BodyRow[]; files: DiffFile[]; scroll: number }
// scroll is where the list ended up, which the view writes back.
export type DiffFrame = { lines: string[]; shown: Shown; scroll: number }

function card(s: DiffState, cols: number): string[] {
  const { w, inner } = cardSize(cols)
  const add = s.files.reduce((n, f) => n + f.add, 0)
  const del = s.files.reduce((n, f) => n + f.del, 0)
  const left: Span[] = [
    [t('diff.files', { n: s.files.length }), BOLD + fg(P.text)],
    [` ${t('diff.changed')}  ·  ${changeWords(s.files)}`, fg(P.sub)],
  ]
  const right: Span[] = [[`+${add}`, BOLD + fg(P.green)], ['  ', ''], [`−${del}`, BOLD + fg(P.red)]]
  const gap = ' '.repeat(Math.max(1, inner - spanWidth(left) - spanWidth(right)))
  const green = addShare(add, del, inner)
  const bar: Span[] = [['━'.repeat(green), fg(P.green)], ['━'.repeat(inner - green), fg(P.red)]]
  const edge = { color: P.surface1 }
  return [` ${frameTop(w, edge)}`, ` ${frameRow([...left, [gap, ''], ...right], w, edge)}`, ` ${frameRow(bar, w, edge)}`, ` ${frameBottom(w, edge)}`]
}

function statusRow(s: DiffState, cols: number): string {
  const left = `${C.pillBg}${C.ink}${C.bold} ${t('diff.pill')} ${C.reset}  ${hint([['enter', t('hints.open')], ['j k', t('hints.move')]])}`
  if (!s.files.length) return left
  const position = `${s.cursor + 1}/${s.files.length} `
  return `${left}\x1b[${Math.max(1, cols - position.length + 1)}G${C.text}${position}${C.reset}`
}

// A message (reading, clean, or git's complaint) in the middle of the body.
function messageRows(message: string, cols: number, total: number): string[] {
  // git's own error can be wider than the pane.
  const text = fit(message, Math.max(1, cols - 2)).trimEnd()
  const pad = Math.max(0, Math.floor((cols - cells(text)) / 2))
  return Array.from({ length: total }, (_, row) => (row === Math.floor(total / 2) - 1 ? `${' '.repeat(pad)}${C.sub}${text}${C.reset}` : ''))
}

// header is the mode header, drawn by the view from the pane's modes.
export function frame(s: DiffState, cols: number, rows: number, header: string): DiffFrame {
  const height = bodyHeight(rows)
  const list = bodyRows(s.files, s.openPath, s.openRows)
  const path = s.root ? `${C.accent}${C.bold}${tilde(s.root)}${C.reset}${s.branch ? `${C.sub}  ${s.branch}${C.reset}` : ''}` : ''
  const lines = [header, path]
  if (s.message) {
    lines.push(...messageRows(s.message, cols, height + 4), statusRow(s, cols))
    // The scroll stays: clamping to no rows would lose the place a passing
    // git failure interrupted.
    return { lines, shown: { rows: [], files: [], scroll: 0 }, scroll: s.scroll }
  }
  const followed = s.follow ? followCursor(list, s.cursor, s.scroll, height) : s.scroll
  const scroll = clampScroll(followed, list.length, height)
  lines.push(...card(s, cols))
  const most = scaleOf(s.files)
  for (let row = 0; row < height; row++) {
    const r = list[scroll + row]
    if (!r || r.kind === 'gap') lines.push('')
    else if (r.kind === 'file') lines.push(fileRow(s.files[r.i], { open: s.files[r.i].path === s.openPath, selected: r.i === s.cursor, width: cols, most }))
    else lines.push(diffRow(r.row, cols))
  }
  lines.push(statusRow(s, cols))
  return { lines, shown: { rows: list, files: s.files, scroll }, scroll }
}
