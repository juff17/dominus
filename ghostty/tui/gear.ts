// The Dominus gear on screen: the rail's mark, which turns as a window opens,
// and the empty board's. Each is a kitty picture shown through placeholder
// cells (kitty.ts), drawn in the theme colour at a whole-number scale and
// sized to fill its cells exactly, so the terminal shows it 1:1 and the
// pixels stay square and sharp instead of being smoothed by a resize.

import { createHash } from 'node:crypto'
import { existsSync } from 'node:fs'
import { join } from 'node:path'
import type { Art } from './gear-art.ts'
import { type ImageId, gridRow, placeGrid, transmitFile } from './kitty.ts'
import { ACCENT } from './palette.ts'
import { png } from './png.ts'
import { writeAtomic } from '../core/json.ts'
import { type Logger, warnOnce } from '../core/log.ts'

// A terminal cell's size in pixels.
export type Cell = { cw: number; ch: number }
// A gear ready to draw: its rows of placeholder cells, and how many cells
// wide they are.
export type GearCells = { rows: readonly string[]; cols: number }
// The art, `px` pixels square, drawn `scale` times over in cols × rows cells.
export type Fit = { px: number; scale: number; cols: number; rows: number }

// At rest and turned half a tooth. Both rails of a window (in its workspace
// and its hub) draw the same pictures on these ids, so whichever is on
// screen has sent them for the other.
export const RAIL_IDS = [5, 6] as const
export const BOARD_ID: ImageId = 7
const PLACEMENT = 1

// The biggest whole-number scale that fits in maxCols × maxRows cells, and
// the cells that takes; null when even 1× doesn't fit.
export function fit(art: Art, cell: Cell, maxCols: number, maxRows: number): Fit | null {
  const px = art.length
  const scale = Math.floor(Math.min(maxCols * cell.cw, maxRows * cell.ch) / px)
  if (scale < 1) return null
  return { px, scale, cols: Math.ceil((px * scale) / cell.cw), rows: Math.ceil((px * scale) / cell.ch) }
}

// The whole of the cells' area, w × h pixels, with the art scaled and
// centred in it and the rest clear, so the cells' background shows through.
export function pixels(art: Art, f: Fit, cell: Cell, color = ACCENT): { w: number; h: number; rgba: Uint8Array } {
  const w = f.cols * cell.cw
  const h = f.rows * cell.ch
  const size = f.px * f.scale
  const left = Math.floor((w - size) / 2)
  const top = Math.floor((h - size) / 2)
  const [r, g, b] = [1, 3, 5].map(i => Number.parseInt(color.slice(i, i + 2), 16))
  const rgba = new Uint8Array(w * h * 4)
  for (let y = 0; y < size; y++) {
    const row = art[Math.floor(y / f.scale)]
    for (let x = 0; x < size; x++) {
      if (row[Math.floor(x / f.scale)] !== '#') continue
      rgba.set([r, g, b, 255], ((top + y) * w + left + x) * 4)
    }
  }
  return { w, h, rgba }
}

// The picture's PNG under `dir`, written the first time an art, size and
// colour is asked for and shared by every window after: the name carries a
// hash of the art, so an edit to it isn't hidden by the old file. Renamed
// into place, so the terminal never reads half a file another window is
// still writing. Throws when it can't be written.
export function gearFile(dir: string, name: string, art: Art, f: Fit, cell: Cell, color = ACCENT): string {
  const drawn = createHash('sha1').update(art.join('\n')).digest('hex').slice(0, 8)
  const path = join(dir, `${name}-${drawn}-${f.scale}x-${f.cols}x${f.rows}-${cell.cw}x${cell.ch}-${color.slice(1)}.png`)
  if (existsSync(path)) return path
  const { w, h, rgba } = pixels(art, f, cell, color)
  writeAtomic(path, png(w, h, rgba))
  return path
}

// Sending an id again replaces its picture and drops its placement, so the
// placement goes with it every time.
export const sendGear = (id: ImageId, path: string, f: Fit): string => transmitFile(id, path) + placeGrid(id, PLACEMENT, f.cols, f.rows)

// Row `row` of the picture's placeholder cells.
export const gearRow = (id: ImageId, f: Fit, row: number): string => gridRow(id, PLACEMENT, row, 0, f.cols)

// A full-width row of `fill` with `cells` centred on it; the fill shows
// through the picture's clear pixels.
export const centredRow = (cells: string, cols: number, w: number, fill: string): string =>
  `${fill}${' '.repeat(w)}\x1b[${Math.floor((w - cols) / 2) + 1}G${fill}${cells}\x1b[0m`

// What the rail and the empty board each keep to show their gear: the cell
// size tmux last gave, and what was last sent to the terminal, so a picture
// goes again only when the size or the theme colour changes, or the caller
// says the terminal lost it (resend). `frames` are the pictures sent
// together, the first one's art deciding the fit (the rail's two turns are
// the same size). A send that fails leaves nothing marked sent, so a draw
// tries again, but no sooner than RETRY_MS after: the rail draws as often as
// a gear turns, and each try writes the pictures afresh.
export type GearFrame = { id: ImageId; name: string; art: Art }
export type GearSenderOptions = { dir: string; frames: readonly GearFrame[]; log: Logger; write?: typeof gearFile; now?: () => number }
export const RETRY_MS = 3000
export type GearSender = {
  readonly cell: Cell | null
  // Takes a cell size read from tmux; true when it changed. null (no client
  // yet) leaves the last one.
  readCell(read: Cell | null): boolean
  resend(): void
  // The gear fitted to maxCols × maxRows, its pictures sent when they need to
  // be; null while there's no cell size, no room, or the pictures failed.
  fit(maxCols: number, maxRows: number): Fit | null
  // What to write ahead of the next frame, once.
  takeSetup(): string
}

export function gearSender({ dir, frames, log, write = gearFile, now = Date.now }: GearSenderOptions): GearSender {
  let cell: Cell | null = null
  let sent = ''
  let setup = ''
  let failed = { spec: '', at: Number.NEGATIVE_INFINITY }
  return {
    get cell() {
      return cell
    },
    readCell(read) {
      if (!read || (read.cw === cell?.cw && read.ch === cell?.ch)) return false
      cell = read
      return true
    },
    resend() {
      sent = ''
      failed = { spec: '', at: Number.NEGATIVE_INFINITY }
    },
    fit(maxCols, maxRows) {
      const at = cell
      const f = at && fit(frames[0].art, at, maxCols, maxRows)
      if (!at || !f) return null
      const spec = `${f.scale} ${f.cols} ${f.rows} ${at.cw} ${at.ch} ${ACCENT}`
      if (spec === sent) return f
      if (spec === failed.spec && now() - failed.at < RETRY_MS) return null
      try {
        setup = frames.map(fr => sendGear(fr.id, write(dir, fr.name, fr.art, f, at), f)).join('')
      } catch (err) {
        failed = { spec, at: now() }
        // Tried again every few seconds, so said once.
        warnOnce(log, 'gear not drawn', err, { path: dir })
        return null
      }
      sent = spec
      log.debug('gear sent', { scale: f.scale, cols: f.cols, rows: f.rows, cw: at.cw, ch: at.ch })
      return f
    },
    takeSetup() {
      const s = setup
      setup = ''
      return s
    },
  }
}

// The placeholder rows of picture `id` at fit f.
export const gearCells = (id: ImageId, f: Fit): GearCells => ({ cols: f.cols, rows: Array.from({ length: f.rows }, (_, r) => gearRow(id, f, r)) })
