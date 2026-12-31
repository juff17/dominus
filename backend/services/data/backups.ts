import { existsSync, mkdirSync, readdirSync, renameSync, rmSync, statSync } from 'node:fs'
import { join } from 'node:path'
import { type Database, headerOf, isDamaged, openDatabase, syncFolder, syncPath } from '../../core/database.ts'
import { type Logger, errorMessage } from '../../core/log.ts'
import { clearDatabase } from './import.ts'
import { type Places, stampOf } from './places.ts'

const KEPT = 5
const DAY_MS = 24 * 3600_000
const NAME = /^dominus-\d{8}-\d{9}\.db$/

export type Backup = { name: string; path: string; at: number; size: number }

export function backupsIn(at: Pick<Places, 'backups'>): Backup[] {
  if (!existsSync(at.backups)) return []
  return readdirSync(at.backups)
    .filter(n => NAME.test(n))
    .sort()
    .reverse()
    .map(name => {
      const path = join(at.backups, name)
      const st = statSync(path)
      return { name, path, at: st.mtimeMs, size: st.size }
    })
}

export function problemsOf(path: string): string[] {
  if (headerOf(path).kind !== 'ours') return ['it isn’t a Dominus database']
  let db: Database | undefined
  try {
    db = openDatabase(path)
    return db.problems()
  } catch (err) {
    if (isDamaged(err)) return [errorMessage(err)]
    throw err
  } finally {
    db?.close()
  }
}

export async function backUp(db: Database, at: Places, log: Pick<Logger, 'info'>, now = Date.now(), spare = ''): Promise<Backup> {
  const started = performance.now()
  mkdirSync(at.backups, { recursive: true, mode: 0o700 })
  const name = `dominus-${stampOf(now)}.db`
  const path = join(at.backups, name)
  const making = `${path}.tmp`
  for (const left of readdirSync(at.backups).filter(n => n.endsWith('.tmp'))) rmSync(join(at.backups, left), { recursive: true, force: true })
  try {
    await db.copyTo(making)
    syncPath(making)
    renameSync(making, path)
    syncFolder(path)
  } catch (err) {
    clearDatabase(making)
    throw err
  }
  for (const old of backupsIn(at).slice(KEPT)) if (old.name !== spare) rmSync(old.path, { force: true })
  const size = statSync(path).size
  log.info('data backed up', { path, size, ms: Math.round(performance.now() - started) })
  return { name, path, at: now, size }
}

export const isBackupDue = (at: Places, now = Date.now()): boolean => now - (backupsIn(at)[0]?.at ?? 0) >= DAY_MS
