import { copyFileSync, chmodSync, existsSync, readFileSync, renameSync, rmSync, statfsSync } from 'node:fs'
import { setTimeout as sleep } from 'node:timers/promises'
import { type Database, type Header, headerOf, isBusy, isDamaged, layoutOf, openDatabase, syncFolder, syncPath } from '../../core/database.ts'
import { writeAtomic } from '../../core/json.ts'
import { type Logger, errCode, errorMessage } from '../../core/log.ts'
import { alivePid } from '../../core/procfs.ts'
import { t } from '../../core/text.ts'
import { type Backup, backupsIn, problemsOf } from './backups.ts'
import { type Imported, clearDatabase, dropHalfCopies, importFiles } from './import.ts'
import type { Kind } from './kinds.ts'
import { type Places, stampOf } from './places.ts'
import { holdApprovals, prepareRestored } from './restored.ts'
import { LAYOUT, TABLES } from './store.ts'

const BUSY_WAIT_MS = 30_000
const STALE = 'stale'
const BUSY_EVERY_MS = 50

type Restored = { backup: Backup | null; damaged: string }
export type Opened =
  | { in: 'database'; db: Database; imported?: Imported; restored?: Restored }
  | { in: 'files'; why: string }
  | { in: 'nothing'; why: string }

export type OpenWorld = { at: Places; kinds: readonly Kind[]; log: Logger; now?: () => number; fsType?: (dir: string) => number; waitMs?: number; step?: (name: string) => void }

const ON_NETWORK: ReadonlySet<number> = new Set([0x6969, 0x517b, 0xff534d42, 0xfe534d42, 0x5346414f, 0x00c36400, 0x01021997, 0x65735546, 0x73757245, 0x0bd00bd0, 0x7461636f, 0x47504653])
const typeOf = (dir: string): number => statfsSync(dir).type >>> 0
const nearest = (path: string): string => {
  let dir = path
  while (!existsSync(dir)) dir = dir.slice(0, dir.lastIndexOf('/')) || '/'
  return dir
}

export function isBeingMoved(at: Pick<Places, 'busy'>): boolean {
  try {
    return alivePid(Number(readFileSync(at.busy, 'utf8')))
  } catch (err) {
    if (errCode(err) === 'ENOENT') return false
    throw err
  }
}

export function restoreFrom({ path }: Pick<Backup, 'path'>, at: Places, kinds: readonly Kind[], how: { isAsked: boolean }): void {
  clearDatabase(at.importing)
  copyFileSync(path, at.importing)
  chmodSync(at.importing, 0o600)
  prepareRestored(at.importing, kinds, how)
  syncPath(at.importing)
  for (const end of ['-wal', '-shm']) rmSync(`${at.database}${end}`, { force: true })
  renameSync(at.importing, at.database)
  syncFolder(at.database)
  rmSync(at.filesRule, { force: true })
}

export function putAside(at: Places, word: string, now = Date.now()): string {
  const to = `${at.database}.${word}-${stampOf(now)}`
  for (const end of ['-wal', '-shm', '']) if (existsSync(`${at.database}${end}`)) renameSync(`${at.database}${end}`, `${to}${end}`)
  syncFolder(at.database)
  return to
}

async function openWhenFree(path: string, waitMs: number): Promise<Database> {
  const until = Date.now() + waitMs
  for (;;) {
    try {
      return openDatabase(path)
    } catch (err) {
      if (!isBusy(err) || Date.now() > until) throw err
    }
    // ast-grep-ignore: await-in-loop
    await sleep(BUSY_EVERY_MS)
  }
}

async function openOrThrow({ at, kinds, log, now = Date.now, fsType = typeOf, waitMs = BUSY_WAIT_MS, step }: OpenWorld): Promise<Opened> {
  function fromFiles(): Opened {
    const newest = backupsIn(at)[0]
    if (newest && !existsSync(at.filesRule)) return fromBackup('')
    if (ON_NETWORK.has(fsType(nearest(at.folder)))) return { in: 'files', why: t('data.why.network') }
    const isStale = existsSync(at.filesRule) && readFileSync(at.filesRule, 'utf8') === STALE
    try {
      const imported = importFiles({ at, kinds, log, now, step, ...(isStale ? { finish: store => holdApprovals(store, kinds, now()) } : {}) })
      return { in: 'database', db: openDatabase(at.database), imported }
    } catch (err) {
      log.error('saved files not imported', { path: at.database, err })
      if (existsSync(at.database)) return { in: 'nothing', why: t('data.why.closed', { path: at.database, err: errorMessage(err) }) }
      tidy()
      if (isStale) return { in: 'nothing', why: t('data.why.stale', { err: errorMessage(err) }) }
      return { in: 'files', why: t('data.why.import', { err: errorMessage(err) }) }
    }
  }

  function tidy(): void {
    try {
      clearDatabase(at.importing)
      dropHalfCopies(at)
    } catch (err) {
      log.warn('unfinished import not removed', { path: at.importing, err })
    }
  }

  function fromBackup(damaged: string): Opened {
    const good = backupsIn(at).find(b => {
      const problems = problemsOf(b.path)
      if (problems.length) log.warn('backup not usable', { path: b.path, problems })
      return !problems.length
    })
    if (good) {
      restoreFrom(good, at, kinds, { isAsked: false })
      log.warn('data restored from a backup', { path: good.path, damaged })
      return { in: 'database', db: openDatabase(at.database), restored: { backup: good, damaged } }
    }
    writeAtomic(at.filesRule, STALE)
    const opened = fromFiles()
    return opened.in === 'database' ? { ...opened, restored: { backup: null, damaged } } : opened
  }

  function replaceDamaged(): Opened {
    const damaged = putAside(at, 'damaged', now())
    rmSync(at.suspect, { force: true })
    log.error('database damaged', { path: damaged })
    return fromBackup(damaged)
  }

  async function open(): Promise<Opened> {
    const db = await openWhenFree(at.database, waitMs)
    try {
      if (layoutOf(db) > LAYOUT) {
        db.close()
        return { in: 'nothing', why: t('data.why.newer') }
      }
      const isWell = !existsSync(at.suspect) || !db.problems().length
      if (isWell && reads(db)) {
        rmSync(at.suspect, { force: true })
        return { in: 'database', db }
      }
      db.close()
      return replaceDamaged()
    } catch (err) {
      db.close()
      throw err
    }
  }

  let header: Header
  try {
    header = headerOf(at.database)
  } catch (err) {
    log.error('database not opened', { path: at.database, err })
    return { in: 'nothing', why: t('data.why.closed', { path: at.database, err: errorMessage(err) }) }
  }
  if (header.kind === 'none') return fromFiles()
  if (header.kind !== 'ours') return replaceDamaged()
  if (header.layout > LAYOUT) return { in: 'nothing', why: t('data.why.newer') }
  try {
    return await open()
  } catch (err) {
    if (isDamaged(err)) return replaceDamaged()
    log.error('database not opened', { path: at.database, err })
    if (isBusy(err)) return { in: 'nothing', why: t('data.why.busy') }
    return { in: 'nothing', why: t('data.why.closed', { path: at.database, err: errorMessage(err) }) }
  }
}

export async function openData(w: OpenWorld): Promise<Opened> {
  try {
    return await openOrThrow(w)
  } catch (err) {
    w.log.error('data not opened', { path: w.at.database, err })
    return { in: 'nothing', why: t('data.why.closed', { path: w.at.database, err: errorMessage(err) }) }
  }
}

const TABLE_NAMES = [...TABLES.matchAll(/CREATE TABLE (\w+)/g)].map(m => m[1])
function reads(db: Database): boolean {
  const there = new Set(db.all("SELECT name FROM sqlite_master WHERE type = 'table'").map(r => r.name))
  return TABLE_NAMES.every(name => there.has(name) && db.get(`SELECT count(*) AS n FROM ${name}`) !== undefined) && db.get('SELECT max(rev) AS rev FROM records') !== undefined
}
