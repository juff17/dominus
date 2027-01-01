import { copyFileSync, chmodSync, existsSync, readFileSync, renameSync, rmSync, statfsSync } from 'node:fs'
import { setTimeout as sleep } from 'node:timers/promises'
import { runningNow } from '../../agents/proposals.ts'
import { type Database, type Header, headerOf, isBusy, isDamaged, layoutOf, openDatabase, syncFolder, syncPath } from '../../core/database.ts'
import { isRecord, readJson, writeAtomic } from '../../core/json.ts'
import { type Logger, errorMessage } from '../../core/log.ts'
import { t } from '../../core/text.ts'
import { type Backup, backupsIn, problemsOf } from './backups.ts'
import { columnsAdded } from './columns.ts'
import { type Imported, clearDatabase, dropHalfCopies, importFiles } from './import.ts'
import type { Kind } from './kinds.ts'
import { type Places, stampOf } from './places.ts'
import { Fact, type RestoreHow, type RestoredFrom, holdOutgoing, prepareRestored, setFact } from './restored.ts'
import { LAYOUT, type SavedStore, TABLES } from './store.ts'

const BUSY_WAIT_MS = 30_000
const STALE = 'stale'
const BUSY_EVERY_MS = 50

export type Opened =
  | { in: 'database'; db: Database; imported?: Imported; backup?: Backup }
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
  const r = readJson(at.busy)
  if (r.found) return isRecord(r.value) && typeof r.value.pid === 'number' && runningNow(r.value)
  if (r.missing || r.err instanceof SyntaxError) return false
  throw r.err
}

export const isNewer = (h: Header): boolean => h.kind === 'ours' && h.layout > LAYOUT

export function restoreFrom({ path }: Pick<Backup, 'path'>, at: Places, kinds: readonly Kind[], how: RestoreHow, step: (name: string) => void = () => {}): void {
  clearDatabase(at.importing)
  copyFileSync(path, at.importing)
  chmodSync(at.importing, 0o600)
  step('backup copied')
  prepareRestored(at.importing, kinds, how)
  step('prepared')
  syncPath(at.importing)
  for (const end of ['-wal', '-shm']) rmSync(`${at.database}${end}`, { force: true })
  renameSync(at.importing, at.database)
  syncFolder(at.database)
  step('renamed')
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
  const rule = (): string | null => (existsSync(at.filesRule) ? readFileSync(at.filesRule, 'utf8') : null)

  function fromFiles(stale: RestoredFrom | null): Opened {
    const instead = (why: string): Opened => ({ in: stale ? 'nothing' : 'files', why })
    if (ON_NETWORK.has(fsType(nearest(at.folder)))) return instead(t('data.why.network'))
    const hold = (db: Database, store: SavedStore) => {
      holdOutgoing(db, store, kinds, now())
      setFact(db, Fact.Restored, JSON.stringify(stale))
    }
    try {
      const imported = importFiles({ at, kinds, log, now, step, ...(stale ? { finish: hold } : {}) })
      return { in: 'database', db: openDatabase(at.database), imported }
    } catch (err) {
      log.error('saved files not imported', { path: at.database, err })
      if (existsSync(at.database)) return { in: 'nothing', why: t('data.why.closed', { path: at.database, err: errorMessage(err) }) }
      tidy()
      return instead(t(stale ? 'data.why.stale' : 'data.why.import', { err: errorMessage(err) }))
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
    if (backupsIn(at).some(b => isNewer(headerOf(b.path)))) return { in: 'nothing', why: t('data.why.newer') }
    const good = backupsIn(at).find(b => {
      const problems = problemsOf(b.path)
      if (problems.length) log.warn('backup not usable', { path: b.path, problems })
      return !problems.length
    })
    if (!good) {
      writeAtomic(at.filesRule, STALE)
      return fromFiles({ at: null, damaged })
    }
    restoreFrom(good, at, kinds, { by: 'itself', from: { at: good.at, damaged } }, step)
    log.warn('data restored from a backup', { path: good.path, damaged })
    return { in: 'database', db: openDatabase(at.database), backup: good }
  }

  function withoutDatabase(): Opened {
    const said = rule()
    if (said === STALE || (said === null && backupsIn(at).length)) return fromBackup('')
    return fromFiles(null)
  }

  function replaceDamaged(): Opened {
    writeAtomic(at.filesRule, STALE)
    step?.('marked stale')
    const damaged = putAside(at, 'damaged', now())
    step?.('damaged set aside')
    rmSync(at.suspect, { force: true })
    log.error('database damaged', { path: damaged })
    return fromBackup(damaged)
  }

  const isWell = (db: Database): boolean => (!existsSync(at.suspect) || !db.problems().length) && reads(db)

  async function open(): Promise<Opened> {
    const db = await openWhenFree(at.database, waitMs)
    let isKept = false
    try {
      if (layoutOf(db) > LAYOUT) return { in: 'nothing', why: t('data.why.newer') }
      isKept = isWell(db)
    } finally {
      if (!isKept) db.close()
    }
    if (!isKept) return replaceDamaged()
    for (const left of [at.suspect, at.filesRule]) rmSync(left, { force: true })
    return { in: 'database', db }
  }

  let header: Header
  try {
    header = headerOf(at.database)
  } catch (err) {
    log.error('database not opened', { path: at.database, err })
    return { in: 'nothing', why: t('data.why.closed', { path: at.database, err: errorMessage(err) }) }
  }
  if (header.kind === 'none') return withoutDatabase()
  if (header.kind !== 'ours') return replaceDamaged()
  if (isNewer(header)) return { in: 'nothing', why: t('data.why.newer') }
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
    const o = await openOrThrow(w)
    if (o.in === 'database') await columnsAdded(o.db, w.at, w.log, Boolean(o.imported ?? o.backup))
    return o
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
