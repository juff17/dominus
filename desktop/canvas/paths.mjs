import { createRequire } from 'node:module'
import { join } from 'node:path'

export const CANVAS = import.meta.dirname
export const DESKTOP = join(CANVAS, '..')
export const REPO = join(DESKTOP, '..')
export const OUT = join(CANVAS, 'out')
export const DIST = join(OUT, 'dist')
export const SAMPLES = join(OUT, 'samples')
export const VENDOR = join(OUT, 'vendor')
export const BOARDS = join(OUT, 'boards')
export const REPORTS = join(OUT, 'reports')
export const SHOTS = join(OUT, 'shots')
export const UPLOAD = join(OUT, 'upload')
export const PROJECT = join(UPLOAD, 'project')
export const SHEETS = join(UPLOAD, 'sheets.json')
export const areaFile = page => join(CANVAS, 'areas', `${page}.mjs`)
export const fromDesktop = createRequire(join(DESKTOP, 'package.json'))
