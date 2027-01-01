import { rmSync } from 'node:fs'
import type { Database } from '../../core/database.ts'
import type { Logger } from '../../core/log.ts'
import type { Only } from '../../core/state-file.ts'
import { backUp, problemsOf } from './backups.ts'
import type { Kind } from './kinds.ts'
import type { Places } from './places.ts'

const JUDGED = 'approvals'
const IS_OPEN = `CASE
  WHEN kind <> '${JUDGED}' THEN NULL
  WHEN json_valid(body) IS NOT 1 THEN 1
  WHEN json_type(body, '$.running') IS NOT NULL THEN 1
  WHEN body ->> '$.status' IN ('done', 'rejected') THEN 0
  WHEN body ->> '$.status' = 'failed' AND json_type(body, '$.result.isFinal') = 'true' THEN 0
  ELSE 1 END`
const PR = `CASE WHEN kind = '${JUDGED}' AND json_valid(body) THEN body ->> '$.pr.key' END`
const ADDED = [
  `ALTER TABLE records ADD COLUMN is_open AS (${IS_OPEN}) VIRTUAL`,
  `ALTER TABLE records ADD COLUMN pr AS (${PR}) VIRTUAL`,
  'CREATE INDEX records_open ON records (kind, id) WHERE is_open = 1',
  'CREATE INDEX records_of_pr ON records (kind, pr, id) WHERE pr IS NOT NULL',
]

const hasColumns = (db: Database): boolean => db.get("SELECT 1 AS yes FROM sqlite_master WHERE type = 'index' AND name = 'records_of_pr'") !== undefined
const addColumns = (db: Database): void => db.together(() => ADDED.forEach(sql => db.run(sql)))

export async function columnsAdded(db: Database, at: Places, log: Pick<Logger, 'info' | 'warn'>, isBackedUp: boolean): Promise<void> {
  if (hasColumns(db)) return
  const started = performance.now()
  try {
    if (!isBackedUp) await soundBackup(db, at, log)
    addColumns(db)
    log.info('approval columns added', { path: at.database, ms: Math.round(performance.now() - started) })
  } catch (err) {
    log.warn('approval columns not added', { path: at.database, err })
  }
}

async function soundBackup(db: Database, at: Places, log: Pick<Logger, 'info'>): Promise<void> {
  const { path } = await backUp(db, at, log)
  const [problem] = problemsOf(path)
  if (!problem) return
  rmSync(path, { force: true })
  throw new Error(problem)
}

export function namesIn(db: Database, kind: Kind): (only?: Only) => string[] {
  const isJudged = kind.name === JUDGED && hasColumns(db)
  const found = (only?: Only) => {
    if (!isJudged || !only) return db.all('SELECT id FROM records WHERE kind = ? ORDER BY id', kind.name)
    if (only === 'open') return db.all('SELECT id FROM records WHERE kind = ? AND is_open = 1 ORDER BY id', kind.name)
    return db.all('SELECT id FROM records WHERE kind = ? AND pr = ? ORDER BY id', kind.name, only.pr)
  }
  return only => found(only).map(r => String(r.id))
}
