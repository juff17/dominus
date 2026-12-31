import { closeSync, fsyncSync, openSync, readSync } from 'node:fs'
import { dirname } from 'node:path'
import { DatabaseSync, type SQLInputValue, type StatementSync, backup } from 'node:sqlite'
import { errCode } from './log.ts'

export type Row = Record<string, unknown>
export type Database = {
  run: (sql: string, ...given: SQLInputValue[]) => number
  all: (sql: string, ...given: SQLInputValue[]) => Row[]
  get: (sql: string, ...given: SQLInputValue[]) => Row | undefined
  together: <T>(fn: () => T) => T
  problems: () => string[]
  copyTo: (path: string) => Promise<void>
  close: () => void
  isOpen: () => boolean
}

const MAGIC = 'SQLite format 3\0'
const HEADER = 100
const APPLICATION = 0x444f4d53
const PAGES_A_STEP = 200
const BUSY = 5
const DAMAGE: ReadonlySet<number> = new Set([11, 26])

const codeOf = (err: unknown): number => {
  const code = err instanceof Error && 'errcode' in err ? err.errcode : 0
  return typeof code === 'number' ? code & 0xff : 0
}
export const isBusy = (err: unknown): boolean => codeOf(err) === BUSY
export const isDamaged = (err: unknown): boolean => DAMAGE.has(codeOf(err))

export type Header = { kind: 'none' } | { kind: 'empty' } | { kind: 'other' } | { kind: 'ours'; layout: number }

export function headerOf(path: string): Header {
  const head = Buffer.alloc(HEADER)
  let n: number
  try {
    const fd = openSync(path, 'r')
    try {
      n = readSync(fd, head, 0, HEADER, 0)
    } finally {
      closeSync(fd)
    }
  } catch (err) {
    if (errCode(err) === 'ENOENT') return { kind: 'none' }
    throw err
  }
  if (n === 0) return { kind: 'empty' }
  if (n < HEADER || head.toString('latin1', 0, MAGIC.length) !== MAGIC || head.readUInt32BE(68) !== APPLICATION) return { kind: 'other' }
  return { kind: 'ours', layout: head.readUInt32BE(60) }
}

export function syncPath(path: string): void {
  const fd = openSync(path, 'r')
  try {
    fsyncSync(fd)
  } finally {
    closeSync(fd)
  }
}
export const syncFolder = (file: string): void => syncPath(dirname(file))

function wrapped(db: DatabaseSync): Database {
  const made = new Map<string, StatementSync>()
  let depth = 0
  const of = (sql: string): StatementSync => {
    let s = made.get(sql)
    if (!s) made.set(sql, (s = db.prepare(sql)))
    return s
  }
  return {
    run: (sql, ...given) => Number(of(sql).run(...given).changes),
    all: (sql, ...given) => of(sql).all(...given),
    get: (sql, ...given) => of(sql).get(...given),
    together: fn => {
      if (depth) return fn()
      db.exec('BEGIN IMMEDIATE')
      depth++
      try {
        const done = fn()
        db.exec('COMMIT')
        return done
      } catch (err) {
        if (db.isTransaction) db.exec('ROLLBACK')
        throw err
      } finally {
        depth--
      }
    },
    problems: () =>
      db
        .prepare('PRAGMA integrity_check(20)')
        .all()
        .map(r => String(r.integrity_check))
        .filter(said => said !== 'ok'),
    copyTo: async path => {
      closeSync(openSync(path, 'wx', 0o600))
      await backup(db, path, { rate: PAGES_A_STEP })
    },
    isOpen: () => db.isOpen,
    close: () => {
      made.clear()
      db.close()
    },
  }
}

export function createDatabase(path: string, layout: number, tables: string): Database {
  closeSync(openSync(path, 'wx', 0o600))
  const db = new DatabaseSync(path)
  try {
    db.exec(`PRAGMA application_id = ${APPLICATION}; PRAGMA user_version = ${layout}; PRAGMA journal_mode = WAL; PRAGMA locking_mode = EXCLUSIVE; PRAGMA synchronous = FULL`)
    db.exec(tables)
    return wrapped(db)
  } catch (err) {
    db.close()
    throw err
  }
}

export function openDatabase(path: string): Database {
  const db = new DatabaseSync(path)
  try {
    db.exec('PRAGMA locking_mode = EXCLUSIVE; PRAGMA journal_mode = WAL; PRAGMA synchronous = FULL; BEGIN IMMEDIATE; COMMIT')
    return wrapped(db)
  } catch (err) {
    db.close()
    throw err
  }
}

export function openCache(path: string, version: number, tables: string, busyMs: number): Database {
  closeSync(openSync(path, 'a', 0o600))
  const db = new DatabaseSync(path)
  try {
    db.exec(`PRAGMA busy_timeout = ${busyMs}; PRAGMA journal_mode = WAL; PRAGMA synchronous = NORMAL;`)
    const cache = wrapped(db)
    const isCurrent = () => layoutOf(cache) === version
    if (!isCurrent())
      cache.together(() => {
        if (!isCurrent()) db.exec(`${tables} PRAGMA user_version = ${version};`)
      })
    return cache
  } catch (err) {
    db.close()
    throw err
  }
}

export const layoutOf = (db: Database): number => Number(db.get('PRAGMA user_version')?.user_version ?? 0)
