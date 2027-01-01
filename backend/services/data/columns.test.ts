import assert from 'node:assert/strict'
import { rmSync, writeFileSync } from 'node:fs'
import { type TestContext, test } from 'node:test'
import { PROJECT } from '../../../tests/fixtures/names.ts'
import { type Database, createDatabase, layoutOf } from '../../core/database.ts'
import { backupsIn } from './backups.ts'
import { type Box, box, opened, quiet } from './old-state.test.ts'
import { LAYOUT, type SavedStore, TABLES, savedStore } from './store.ts'

const KEY = `github.com/${PROJECT}#77`
const OPEN: Record<string, object> = {
  pending: { status: 'pending' },
  scheduled: { status: 'scheduled' },
  handed: { status: 'handed' },
  failed: { status: 'failed', result: { ok: false } },
  'failed-odd': { status: 'failed', result: { isFinal: 'true' } },
  'done-running': { status: 'done', running: { pid: 1 } },
  'final-running': { status: 'failed', result: { isFinal: true }, running: true },
  'no-status': {},
  unknown: { status: 'later' },
}
const SETTLED: Record<string, object> = {
  done: { status: 'done' },
  rejected: { status: 'rejected', result: { ok: true, message: 'Rejected' } },
  final: { status: 'failed', result: { ok: false, isFinal: true } },
}
const nameOf = (id: string): string => `${id}.json`
const namesOf = (...of: object[]): string[] => of.flatMap(Object.keys).map(nameOf).sort()

const folderIn = (b: Box, store: SavedStore) => {
  const folder = store.folder(b.path('dominus/approvals'))
  assert.ok(folder)
  return folder
}

function fill(b: Box, db: Database): void {
  const folder = folderIn(b, savedStore(db, b.kinds))
  for (const [id, more] of Object.entries({ ...OPEN, ...SETTLED })) folder.write(nameOf(id), { id, kind: 'reply', pr: { key: KEY }, ...more })
}

function olderDatabase(t: TestContext): Box {
  const b = box(t, { isEmpty: true })
  b.write('dominus/kept', '')
  const db = createDatabase(b.at.database, LAYOUT, TABLES)
  fill(b, db)
  db.close()
  return b
}

test('a database from before the columns is backed up once, gets them, and lists only what is open', async t => {
  const b = olderDatabase(t)
  const { db } = await opened(t, b)
  const folder = folderIn(b, savedStore(db, b.kinds))
  assert.deepEqual(folder.names('open'), namesOf(OPEN))
  assert.deepEqual(folder.names(), namesOf(OPEN, SETTLED), 'a settled one was lost')
  assert.deepEqual([layoutOf(db), db.problems(), backupsIn(b.at).length], [LAYOUT, [], 1])
  db.close()
  const again = await opened(t, b)
  assert.deepEqual(folderIn(b, savedStore(again.db, b.kinds)).names('open'), namesOf(OPEN))
  assert.equal(backupsIn(b.at).length, 1, 'backed up at every start')
})

test('an approval leaves the open ones when it settles, and comes back when it is open again', async t => {
  const b = box(t, { isEmpty: true })
  const { db } = await opened(t, b)
  const folder = folderIn(b, savedStore(db, b.kinds))
  const seen = ['pending', 'done', 'failed', 'rejected', 'scheduled'].map(status => {
    folder.write('a.json', { id: 'a', kind: 'reply', status })
    return folder.names('open').length
  })
  assert.deepEqual(seen, [1, 0, 1, 0, 1])
  assert.deepEqual(db.problems(), [])
})

test('an approval the database can’t judge counts as open, so the code that warns about it still reads it', async t => {
  const b = box(t, { isEmpty: true })
  const { db } = await opened(t, b)
  const store = savedStore(db, b.kinds)
  const kind = b.kinds.find(k => k.name === 'approvals')
  assert.ok(kind)
  const bodies = { broken: '{ "status": "done"', none: null, text: '"done"', list: '[{"status":"done"}]' }
  for (const [id, body] of Object.entries(bodies)) store.put(kind, { id: nameOf(id), body }, 1)
  assert.deepEqual(folderIn(b, store).names('open'), namesOf(bodies))
})

test('the approvals of one PR are found by its key, settled or not, and no other', async t => {
  const b = box(t, { isEmpty: true })
  const { db } = await opened(t, b)
  fill(b, db)
  const folder = folderIn(b, savedStore(db, b.kinds))
  folder.write('other.json', { id: 'other', kind: 'reply', status: 'done', pr: { key: `${KEY}8` } })
  folder.write('bare.json', { id: 'bare', kind: 'reply', status: 'done', pr: KEY })
  assert.deepEqual(folder.names({ pr: KEY }), namesOf(OPEN, SETTLED))
  assert.deepEqual(folder.names({ pr: `${KEY}8` }), ['other.json'])
})

test('other folders list everything, whatever they are asked', async t => {
  const b = box(t)
  const { db } = await opened(t, b)
  const notes = savedStore(db, b.kinds).folder(b.path('dominus/notes'))
  assert.equal(notes?.names().length, 2)
  assert.deepEqual([notes?.names('open'), notes?.names({ pr: KEY })], [notes?.names(), notes?.names()])
})

test('when the backup before the change fails, nothing is changed, every approval is listed, and the next start tries again', async t => {
  const b = olderDatabase(t)
  writeFileSync(b.at.backups, 'in the way')
  const { log, said } = quiet()
  const { db } = await opened(t, b, { log })
  assert.deepEqual(folderIn(b, savedStore(db, b.kinds)).names('open'), namesOf(OPEN, SETTLED))
  assert.ok(said.some(([level, message]) => level === 'warn' && message === 'approval columns not added'))
  db.close()
  rmSync(b.at.backups)
  const again = await opened(t, b)
  assert.deepEqual(folderIn(b, savedStore(again.db, b.kinds)).names('open'), namesOf(OPEN))
})
