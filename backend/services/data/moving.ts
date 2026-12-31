import { closeSync, copyFileSync, existsSync, mkdirSync, openSync, readdirSync, rmSync, writeSync } from 'node:fs'
import { basename, dirname, join } from 'node:path'
import { headerOf, isDamaged, layoutOf, openDatabase, syncPath } from '../../core/database.ts'
import { writeAtomic } from '../../core/json.ts'
import { type Logger, errorMessage, logger } from '../../core/log.ts'
import { type Backup, backUp, backupsIn, problemsOf } from './backups.ts'
import { exportInPlace } from './export.ts'
import { copyFiles } from './import.ts'
import { type Kind, kinds as allKinds } from './kinds.ts'
import { lateFiles } from './late.ts'
import { isBeingMoved, putAside, restoreFrom } from './open.ts'
import { type Places, places } from './places.ts'
import { LAYOUT, savedStore } from './store.ts'

const ROLLED_BACK = 'rolled-back'
const SET_ASIDE_KEPT = 2

type MoveWorld = { at?: Places; kinds?: readonly Kind[]; log?: Logger; step?: (name: string) => void }

type WrittenBack = { aside: string; copies: string; differences: number }

export class CantMove extends Error {}

export const layoutOfData = (at = places()): number => {
  const header = headerOf(at.database)
  return header.kind === 'ours' ? header.layout : LAYOUT
}

export function holdData(at = places()): () => void {
  if (isBeingMoved(at)) throw new CantMove('another command is already moving your data. Wait for it to finish, then try again')
  mkdirSync(at.folder, { recursive: true, mode: 0o700 })
  rmSync(at.busy, { force: true })
  let fd: number
  try {
    fd = openSync(at.busy, 'wx', 0o600)
  } catch (err) {
    throw new CantMove(`${at.busy} couldn’t be written: ${errorMessage(err)}`)
  }
  writeSync(fd, String(process.pid))
  closeSync(fd)
  return () => rmSync(at.busy, { force: true })
}

export const isInDatabase = (at = places()): boolean => headerOf(at.database).kind !== 'none'

function prune(at: Places): void {
  const old = readdirSync(dirname(at.database))
    .filter(n => n.startsWith(`${basename(at.database)}.${ROLLED_BACK}-`))
    .sort()
  for (const name of old.slice(0, -SET_ASIDE_KEPT)) rmSync(join(dirname(at.database), name), { force: true })
}

export function writeBackToFiles({ at = places(), kinds = allKinds(), log = logger('data'), step = () => {} }: MoveWorld = {}): WrittenBack {
  const header = headerOf(at.database)
  if (header.kind === 'none') return { aside: '', copies: '', differences: 0 }
  if (header.kind !== 'ours') throw new CantMove(`${at.database} is damaged. Run dominus data restore first`)
  if (header.layout > LAYOUT) throw new CantMove(`${at.database} is from a newer version of Dominus, which has to write it back to files itself`)
  const db = openDatabase(at.database)
  let copies: string
  let differences: number
  try {
    const store = savedStore(db, kinds)
    const late = lateFiles({ at, db, store, kinds, log, hasOldWatcher: () => db.get("SELECT value FROM facts WHERE name = 'oldWatchers'")?.value !== 'none' })
    late.sweep()
    differences = late.differences().length
    copies = copyFiles(at, kinds, log)
    step('files copied')
    exportInPlace(db, { store, kinds, log, step })
  } finally {
    db.close()
  }
  writeAtomic(at.filesRule, '')
  syncPath(at.filesRule)
  step('files rule')
  const aside = putAside(at, ROLLED_BACK)
  prune(at)
  step('done')
  log.info('database set aside', { path: aside })
  return { aside, copies, differences }
}

export function backupNamed(name: string | undefined, at = places()): Backup {
  const all = backupsIn(at)
  const found = name ? all.find(b => b.name === name || b.path === name) : all[0]
  if (!found) throw new CantMove(name ? `there is no backup ${name}. dominus data lists them` : 'there is no backup yet')
  const problems = problemsOf(found.path)
  if (problems.length) throw new CantMove(`${found.name} can’t be used: ${problems[0]}`)
  return found
}

async function keepPresent(at: Places, kinds: readonly Kind[], log: Logger): Promise<string> {
  if (!existsSync(at.database)) return copyFiles(at, kinds, log)
  const { kind } = headerOf(at.database)
  if (kind !== 'ours') return putAside(at, 'damaged')
  try {
    const db = openDatabase(at.database)
    try {
      if (layoutOf(db) > LAYOUT) throw new CantMove(`${at.database} is from a newer version of Dominus. Update Dominus first`)
      return (await backUp(db, at, log)).path
    } finally {
      db.close()
    }
  } catch (err) {
    if (!isDamaged(err)) throw err
    return putAside(at, 'damaged')
  }
}

export async function restoreBackup(name: string | undefined, { at = places(), kinds = allKinds(), log = logger('data') }: MoveWorld = {}): Promise<{ backup: Backup; present: string }> {
  const backup = backupNamed(name, at)
  const held = join(at.folder, `${backup.name}.restoring`)
  rmSync(held, { force: true })
  copyFileSync(backup.path, held)
  try {
    const present = await keepPresent(at, kinds, log)
    restoreFrom({ path: held }, at, kinds, { isAsked: true })
    log.info('backup restored', { path: backup.path, present })
    return { backup, present }
  } finally {
    rmSync(held, { force: true })
  }
}
