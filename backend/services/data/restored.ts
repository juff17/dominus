import { type Database, openDatabase } from '../../core/database.ts'
import { type OnDisk, filesOf } from './files.ts'
import { noteTaken } from './import.ts'
import type { Kind } from './kinds.ts'
import { held } from './outgoing.ts'
import { type SavedStore, savedStore } from './store.ts'

export const Fact = { ImportedAt: 'importedAt', Restored: 'restored', HoldLate: 'holdLate', OldWatchers: 'oldWatchers', ToldDiffer: 'toldDiffer', ToldBackup: 'toldBackup' } as const
type Fact = (typeof Fact)[keyof typeof Fact]

export const factOf = (db: Database, name: Fact): string | undefined => db.get('SELECT value FROM facts WHERE name = ?', name)?.value as string | undefined
export const setFact = (db: Database, name: Fact, value: string): void => void db.run('INSERT OR REPLACE INTO facts (name, value) VALUES (?, ?)', name, value)
export const dropFact = (db: Database, name: Fact): void => void db.run('DELETE FROM facts WHERE name = ?', name)

export type RestoredFrom = { at: number | null; damaged: string }

export function holdOutgoing(db: Database, store: SavedStore, kinds: readonly Kind[], now = Date.now()): void {
  for (const kind of kinds.filter(k => k.name === 'approvals' || k.name === 'drafts'))
    for (const row of store.rows(kind)) {
      const body = held(kind, row.body, now)
      if (body !== row.body) store.put(kind, { id: row.id, body }, row.at, row.pos)
    }
  setFact(db, Fact.HoldLate, 'yes')
}

export type Seen = { has: (file: OnDisk) => boolean; isSure: boolean }
export type RestoreHow = { by: 'user'; seen: Seen } | { by: 'itself'; from: RestoredFrom }

function takeFilesAsSeen(db: Database, kinds: readonly Kind[], seen: Seen): void {
  db.run('DELETE FROM differences')
  for (const kind of kinds) for (const file of filesOf(kind)) if (!file.problem && seen.has(file)) noteTaken(db, kind, file)
}

export function prepareRestored(path: string, kinds: readonly Kind[], how: RestoreHow): void {
  const db = openDatabase(path)
  try {
    db.together(() => {
      holdOutgoing(db, savedStore(db, kinds), kinds)
      dropFact(db, Fact.Restored)
      if (how.by === 'itself') return void setFact(db, Fact.Restored, JSON.stringify(how.from))
      takeFilesAsSeen(db, kinds, how.seen)
      if (how.seen.isSure) dropFact(db, Fact.HoldLate)
    })
  } finally {
    db.close()
  }
}
