import { chmodSync, copyFileSync, constants, existsSync, mkdirSync, readdirSync, renameSync, rmSync } from 'node:fs'
import { basename, join } from 'node:path'
import { type Database, createDatabase, syncFolder } from '../../core/database.ts'
import { type Logger, errCode } from '../../core/log.ts'
import { type OnDisk, UNREAD, copyInto, filesOf } from './files.ts'
import { type Kind, type Piece, joined, sumOf } from './kinds.ts'
import { type Places, stampOf } from './places.ts'
import { LAYOUT, type SavedStore, TABLES, savedStore } from './store.ts'

const COPIES_KEPT = 2
const CANT_READ: ReadonlySet<string> = new Set(['EACCES', 'EPERM', 'ENOENT', 'EISDIR', 'ERR_FS_EISDIR'])

export type Trouble = { path: string; err: string; copy: string }
export type Imported = { counts: Map<string, number>; troubles: Trouble[] }
export type ImportWorld = { at: Places; kinds: readonly Kind[]; log: Pick<Logger, 'debug' | 'info' | 'warn'>; now?: () => number; step?: (name: string) => void; finish?: (db: Database, store: SavedStore) => void }

const copiesIn = (backups: string): string[] =>
  existsSync(backups)
    ? readdirSync(backups)
        .filter(n => n.startsWith('files-'))
        .sort()
    : []

function clear(path: string): void {
  for (const end of ['', '-wal', '-shm', '-journal']) rmSync(`${path}${end}`, { force: true })
}

export function dropHalfCopies({ backups }: Pick<Places, 'backups'>): void {
  for (const name of copiesIn(backups).filter(n => n.endsWith('.tmp'))) rmSync(join(backups, name), { recursive: true, force: true })
}

export function copyFiles(at: Places, kinds: readonly Kind[], log: Pick<Logger, 'warn'>, now = Date.now()): string {
  dropHalfCopies(at)
  const to = join(at.backups, `files-${stampOf(now)}`)
  const making = `${to}.tmp`
  mkdirSync(making, { recursive: true, mode: 0o700 })
  for (const kind of kinds)
    for (const { path } of filesOf(kind)) {
      const folder = join(making, kind.name)
      mkdirSync(folder, { recursive: true, mode: 0o700 })
      try {
        copyFileSync(path, join(folder, basename(path)), constants.COPYFILE_FICLONE)
        chmodSync(join(folder, basename(path)), 0o600)
      } catch (err) {
        if (!CANT_READ.has(String(errCode(err)))) throw err
        if (errCode(err) !== 'ENOENT') log.warn('file not copied', { path, err })
      }
    }
  renameSync(making, to)
  for (const old of copiesIn(at.backups).slice(0, -COPIES_KEPT)) rmSync(join(at.backups, old), { recursive: true, force: true })
  return to
}

export function noteTaken(db: Database, kind: Kind, file: Pick<OnDisk, 'path' | 'stamp' | 'pieces'>, trouble?: Trouble): void {
  db.run('INSERT OR REPLACE INTO files (path, kind, stamp, problem, copy) VALUES (?, ?, ?, ?, ?)', file.path, kind.name, trouble && !trouble.copy ? UNREAD : file.stamp, trouble?.err ?? null, trouble?.copy ?? null)
  for (const p of file.pieces) db.run('INSERT OR REPLACE INTO taken (kind, id, sum) VALUES (?, ?, ?)', kind.name, p.id, sumOf(p.body))
}

export function setAside(at: Places, file: OnDisk, log: Pick<Logger, 'warn'>, now = Date.now()): Trouble | undefined {
  const { problem } = file
  if (!problem) return undefined
  const copy = problem.isDamage ? copyInto(join(at.unread, stampOf(now)), problem.path) : ''
  log.warn('saved file not read', { path: problem.path, err: problem.err, copy })
  return { path: problem.path, err: problem.err, copy }
}

const isSame = (a: readonly Piece[], b: readonly Piece[]): boolean => a.length === b.length && a.every((p, i) => p.id === b[i].id && p.body === b[i].body)

function check(store: SavedStore, kind: Kind, files: readonly OnDisk[]): number {
  const wanted = files.flatMap(f => f.pieces)
  const saved = store.rows(kind)
  if (!isSame(saved, wanted)) throw new Error(`${kind.name}: ${saved.length} records were saved for the ${wanted.length} in ${kind.path}, or they differ`)
  if (kind.shape.as === 'folder' || kind.shape.as === 'marks') return saved.length
  if (JSON.stringify(joined(kind.shape, saved)) !== JSON.stringify(joined(kind.shape, wanted))) throw new Error(`${kind.name}: what was saved reads differently from ${kind.path}`)
  return saved.length
}

export function importFiles({ at, kinds, log, now = Date.now, step = () => {}, finish = () => {} }: ImportWorld): Imported {
  const started = performance.now()
  mkdirSync(at.folder, { recursive: true, mode: 0o700 })
  clear(at.importing)
  step('started')
  copyFiles(at, kinds, log, now())
  step('files copied')
  const db = createDatabase(at.importing, LAYOUT, TABLES)
  const troubles: Trouble[] = []
  const counts = new Map<string, number>()
  try {
    const store = savedStore(db, kinds, { now })
    step('database made')
    db.together(() => {
      for (const kind of kinds) {
        const files = filesOf(kind)
        let pos = 0
        for (const file of files) {
          for (const piece of file.pieces) store.put(kind, piece, file.at, ++pos)
          const trouble = setAside(at, file, log, now())
          if (trouble) troubles.push(trouble)
          noteTaken(db, kind, file, trouble)
        }
        counts.set(kind.name, check(store, kind, files))
        step(`took ${kind.name}`)
      }
      db.run("INSERT INTO facts (name, value) VALUES ('importedAt', ?)", String(now()))
      step('checked')
      finish(db, store)
    })
    step('committed')
  } finally {
    db.close()
  }
  step('closed')
  syncFolder(at.importing)
  renameSync(at.importing, at.database)
  syncFolder(at.database)
  step('renamed')
  rmSync(at.filesRule, { force: true })
  step('done')
  log.info('saved files imported', { path: at.database, ms: Math.round(performance.now() - started), records: Object.fromEntries(counts), unread: troubles.length })
  return { counts, troubles }
}

export { clear as clearDatabase }
