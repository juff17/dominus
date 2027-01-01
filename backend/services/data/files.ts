import { type Stats, copyFileSync, mkdirSync, readdirSync, statSync } from 'node:fs'
import { basename, dirname, join } from 'node:path'
import { readPlain } from '../../core/json.ts'
import { errCode, errorMessage } from '../../core/log.ts'
import { type Kind, type Piece, linePieces, split } from './kinds.ts'

type Problem = { path: string; err: string; isDamage: boolean }
export type OnDisk = { path: string; stamp: string; at: number; pieces: Piece[]; problem?: Problem }

const LEFT_OVER = /\.(?:tmp|lock)$|\.lock\.stale\.|\.broken-/
const isRecordFile = (kind: Kind, name: string): boolean => (kind.shape.as === 'marks' ? !LEFT_OVER.test(name) && !name.startsWith('.') : name.endsWith('.json'))

export type Stat = { path: string; stamp: string; at: number }
export const stampFrom = (st: Stats): string => `${st.ino}:${st.size}:${st.mtimeMs}`
export function statOf(path: string): Stat | null {
  const st = statSync(path, { throwIfNoEntry: false })
  return st ? { path, stamp: stampFrom(st), at: st.mtimeMs } : null
}

export function pathsOf(kind: Kind): string[] {
  if (kind.shape.as !== 'folder' && kind.shape.as !== 'marks') return [kind.path]
  try {
    return readdirSync(kind.path, { withFileTypes: true })
      .filter(e => !e.isDirectory() && isRecordFile(kind, e.name))
      .map(e => join(kind.path, e.name))
      .sort()
  } catch (err) {
    if (errCode(err) === 'ENOENT') return []
    throw err
  }
}

function linesIn(text: string): { lines: unknown[]; bad: number } {
  const lines: unknown[] = []
  let bad = 0
  for (const line of text.split('\n').filter(Boolean)) {
    try {
      lines.push(JSON.parse(line))
    } catch (err) {
      if (!(err instanceof SyntaxError)) throw err
      bad++
    }
  }
  return { lines, bad }
}

function piecesIn(kind: Kind, path: string): { pieces: Piece[]; bad: number } {
  if (kind.shape.as === 'marks') return { pieces: [{ id: basename(path), body: null }], bad: 0 }
  const text = readPlain(path)
  if (kind.shape.as === 'lines') {
    const { lines, bad } = linesIn(text)
    return { pieces: linePieces(lines), bad }
  }
  const value: unknown = JSON.parse(text)
  return { pieces: kind.shape.as === 'folder' ? [{ id: basename(path), body: JSON.stringify(value) }] : split(kind.shape, value), bad: 0 }
}

export function readOne(kind: Kind, stat: Stat): OnDisk {
  try {
    const { pieces, bad } = piecesIn(kind, stat.path)
    return { ...stat, pieces, ...(bad ? { problem: { path: stat.path, err: `${bad} lines can’t be read`, isDamage: true } } : {}) }
  } catch (err) {
    return { ...stat, pieces: [], problem: { path: stat.path, err: errorMessage(err), isDamage: err instanceof SyntaxError || errCode(err) === 'EFTYPE' } }
  }
}

export const UNREAD = 'unread'

export function filesOf(kind: Kind): OnDisk[] {
  const unread = (path: string, err: unknown): OnDisk[] => [{ path, stamp: UNREAD, at: 0, pieces: [], problem: { path, err: errorMessage(err), isDamage: false } }]
  const read = (path: string): OnDisk[] => {
    try {
      const stat = statOf(path)
      return stat ? [readOne(kind, stat)] : []
    } catch (err) {
      return unread(path, err)
    }
  }
  try {
    return pathsOf(kind).flatMap(read)
  } catch (err) {
    return unread(kind.path, err)
  }
}

export function copyInto(folder: string, path: string): string {
  if (!statSync(path).isFile()) return ''
  mkdirSync(folder, { recursive: true, mode: 0o700 })
  const to = join(folder, `${basename(dirname(path))}-${basename(path)}`)
  copyFileSync(path, to)
  return to
}
