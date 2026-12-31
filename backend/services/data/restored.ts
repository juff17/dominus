import { type Database, openDatabase } from '../../core/database.ts'
import { type JsonRecord, isRecord } from '../../core/json.ts'
import { t } from '../../core/text.ts'
import { filesOf } from './files.ts'
import { noteTaken } from './import.ts'
import type { Kind } from './kinds.ts'
import { type SavedStore, savedStore } from './store.ts'

const MAY_BE_SENT: ReadonlySet<unknown> = new Set(['pending', 'scheduled', 'failed'])

const held = (p: JsonRecord, now: number): JsonRecord => {
  const { running: _, ...rest } = p
  return { ...rest, status: 'failed', reported: false, result: { ok: false, message: t('data.maybeSent'), at: now, auto: false, isCutOff: true, isForUser: true } }
}

export function holdApprovals(store: SavedStore, kinds: readonly Kind[], now = Date.now()): void {
  const kind = kinds.find(k => k.name === 'approvals')
  if (!kind) return
  for (const row of store.rows(kind)) {
    const p: unknown = JSON.parse(row.body ?? 'null')
    if (isRecord(p) && MAY_BE_SENT.has(p.status)) store.put(kind, { id: row.id, body: JSON.stringify(held(p, now)) }, row.at, row.pos)
  }
}

function takeFilesAsSeen(db: Database, kinds: readonly Kind[]): void {
  db.run('DELETE FROM differences')
  for (const kind of kinds) for (const file of filesOf(kind)) if (!file.problem) noteTaken(db, kind, file)
}

export function prepareRestored(path: string, kinds: readonly Kind[], { isAsked }: { isAsked: boolean }): void {
  const db = openDatabase(path)
  try {
    db.together(() => {
      holdApprovals(savedStore(db, kinds), kinds)
      if (isAsked) takeFilesAsSeen(db, kinds)
    })
  } finally {
    db.close()
  }
}
