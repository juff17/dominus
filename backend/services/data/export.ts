import { existsSync, mkdirSync, readdirSync, renameSync, rmSync, statSync, utimesSync } from 'node:fs'
import { basename, dirname, join } from 'node:path'
import { type Database, syncFolder, syncPath } from '../../core/database.ts'
import { writeAtomic } from '../../core/json.ts'
import type { Logger } from '../../core/log.ts'
import { pathsOf, readOne, statOf } from './files.ts'
import { type Kind, joined, isFolder } from './kinds.ts'
import { textIn } from './late.ts'
import { stampOf } from './places.ts'
import type { Saved, SavedStore } from './store.ts'

type ExportWorld = { store: SavedStore; kinds: readonly Kind[]; log: Pick<Logger, 'info' | 'warn'>; step?: (name: string) => void }

function textOf(kind: Kind, rows: readonly Saved[]): string {
  if (kind.shape.as === 'lines') return rows.map(r => `${r.body}\n`).join('')
  return textIn(kind, joined(kind.shape, rows))
}

function writeFolder(kind: Kind, to: string, rows: readonly Saved[]): number {
  mkdirSync(to, { recursive: true, mode: 0o700 })
  for (const r of rows) {
    const path = join(to, r.id)
    writeAtomic(path, r.body === null ? '' : textIn(kind, JSON.parse(r.body)))
    utimesSync(path, r.at / 1000, r.at / 1000)
  }
  return rows.length
}

function verify(kind: Kind, rows: readonly Saved[]): void {
  const found = pathsOf(kind).flatMap(path => {
    const stat = statOf(path)
    const file = stat && readOne(kind, stat)
    return file && !file.problem ? file.pieces : []
  })
  const bodies = new Map(found.map(p => [p.id, p.body]))
  for (const r of rows) if (bodies.get(r.id) !== r.body && kind.shape.as !== 'lines') throw new Error(`${kind.path} doesn’t hold ${r.id || 'what was saved'} after the export`)
  if (kind.shape.as === 'lines' && found.length !== rows.length) throw new Error(`${kind.path} holds ${found.length} lines and not ${rows.length}`)
}

export function exportInPlace(db: Database, { store, kinds, log, step = () => {} }: ExportWorld): void {
  const unread = new Map(db.all('SELECT path, copy FROM files WHERE problem IS NOT NULL').map(r => [String(r.path), String(r.copy ?? '')]))
  const spare = (path: string): void => {
    const copy = unread.get(path)
    if (copy === undefined || (copy && existsSync(copy)) || !existsSync(path)) return
    const to = `${path}.unread-${stampOf()}`
    renameSync(path, to)
    log.warn('unread file kept aside', { path: to })
  }
  for (const kind of kinds) {
    const rows = store.rows(kind)
    if (rows.length) for (const path of isFolder(kind) ? rows.map(r => join(kind.path, r.id)) : [kind.path]) spare(path)
    if (isFolder(kind)) {
      if (rows.length) writeFolder(kind, kind.path, rows)
      const names = new Set(rows.map(r => r.id))
      for (const path of pathsOf(kind)) if (!names.has(basename(path)) && !unread.has(path)) rmSync(path, { force: true })
    } else if (rows.length) writeAtomic(kind.path, textOf(kind, rows))
    else if (!unread.has(kind.path)) rmSync(kind.path, { force: true })
    verify(kind, rows)
    for (const path of pathsOf(kind)) if (existsSync(path)) syncPath(path)
    if (existsSync(kind.path)) syncFolder(kind.path)
    if (isFolder(kind) && existsSync(kind.path)) syncPath(kind.path)
    step(`wrote ${kind.name}`)
  }
  log.info('data written back to files', { records: Object.fromEntries(store.counts()) })
}

export class FolderTaken extends Error {}

export function exportTo(folder: string, { store, kinds, log }: ExportWorld): number {
  if (existsSync(folder) && (!statSync(folder).isDirectory() || readdirSync(folder).length)) throw new FolderTaken(folder)
  mkdirSync(folder, { recursive: true, mode: 0o700 })
  const parents = new Set(kinds.filter(isFolder).map(k => k.path))
  let files = 0
  for (const kind of kinds) {
    const rows = store.rows(kind)
    if (!rows.length) continue
    const to = parents.has(dirname(kind.path)) ? join(folder, basename(dirname(kind.path)), basename(kind.path)) : join(folder, basename(kind.path))
    if (isFolder(kind)) files += writeFolder(kind, to, rows)
    else {
      writeAtomic(to, textOf(kind, rows))
      files++
    }
  }
  log.info('data exported', { path: folder, files })
  return files
}
