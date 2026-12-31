import assert from 'node:assert/strict'
import { existsSync, readFileSync, readdirSync, statSync, writeFileSync } from 'node:fs'
import { basename } from 'node:path'
import { test } from 'node:test'
import { createDatabase } from '../../core/database.ts'
import { backUp, backupsIn } from './backups.ts'
import { lateFiles } from './late.ts'
import { CantMove, holdData, isInDatabase, layoutOfData, restoreBackup, writeBackToFiles } from './moving.ts'
import { NAMES, box, closeQuietly, opened, quiet } from './old-state.test.ts'
import { openData } from './open.ts'
import { savedStore } from './store.ts'

const parsed = (path: string): unknown => {
  const text = readFileSync(path, 'utf8')
  return path.endsWith('.jsonl') ? text.trim().split('\n').map(l => JSON.parse(l)) : text === '' ? '' : JSON.parse(text)
}

test('going back to files with nothing changed gives every old file back as it was', async t => {
  const b = box(t)
  const had = new Map(NAMES.map(name => [name, parsed(b.path(name))]))
  const seenAt = statSync(b.path('agent-hub/reviewed/s-1')).mtimeMs
  ;(await opened(t, b)).db.close()
  const { aside, differences } = writeBackToFiles({ at: b.at, kinds: b.kinds, log: quiet().log })
  assert.deepEqual(Object.keys(b.files()).sort(), [...NAMES].sort())
  for (const [name, value] of had) assert.deepEqual(parsed(b.path(name)), value, name)
  assert.equal(statSync(b.path('agent-hub/reviewed/s-1')).mtimeMs, seenAt)
  assert.ok(existsSync(aside), 'the database is kept aside')
  assert.equal(differences, 0)
  assert.equal(isInDatabase(b.at), false)
})

test('going back takes along what was added, changed and removed since, and what a watcher wrote last', async t => {
  const b = box(t)
  const { db } = await opened(t, b)
  const store = savedStore(db, b.kinds)
  store.whole(b.path('agent-hub/todos.json'))?.write({ v: 1, items: [{ id: 'new', title: 'New' }] })
  store.whole(b.path('agent-hub/hub.json'))?.remove()
  store.folder(b.path('dominus/approvals'))?.remove('1002-reply.json')
  store.folder(b.path('dominus/approvals'))?.write('2000-open.json', { id: '2000-open', status: 'done' })
  store.lines(b.path('dominus/approvals/log.jsonl'))?.add({ kind: 'open', ok: true }, 1_000_000)
  db.close()
  b.write('dominus/notes/last.json', { title: 'Last' })
  writeBackToFiles({ at: b.at, kinds: b.kinds, log: quiet().log })
  assert.deepEqual(b.read('agent-hub/todos.json'), { v: 1, items: [{ id: 'new', title: 'New' }] })
  assert.equal(existsSync(b.path('agent-hub/hub.json')), false)
  assert.deepEqual(readdirSync(b.path('dominus/approvals')).sort(), ['1001-push.json', '2000-open.json', 'log.jsonl'])
  assert.equal((parsed(b.path('dominus/approvals/log.jsonl')) as unknown[]).length, 3)
  assert.deepEqual(b.read('dominus/notes/last.json'), { title: 'Last' })
})

test('updating again after going back imports the files, with what the older version did in between', async t => {
  const b = box(t)
  const { db } = await opened(t, b)
  await backUp(db, b.at, quiet().log)
  db.close()
  writeBackToFiles({ at: b.at, kinds: b.kinds, log: quiet().log })
  b.write('agent-hub/todos.json', { v: 1, items: [{ id: 'old', title: 'By the older version' }] })
  const again = await opened(t, b)
  assert.ok(again.imported, 'the backup came back in place of the newer files')
  const store = savedStore(again.db, b.kinds)
  assert.deepEqual(store.whole(b.path('agent-hub/todos.json'))?.read(), { found: true, value: { v: 1, items: [{ id: 'old', title: 'By the older version' }] } })
  assert.deepEqual(lateFiles({ at: b.at, db: again.db, store, kinds: b.kinds, log: quiet().log }).sweep({ isThorough: true }).added, 0)
})

test('a file that could not be read stays as it is when going back', async t => {
  const b = box(t)
  writeFileSync(b.path('dominus/approvals/1001-push.json'), '{ cut')
  writeFileSync(b.path('agent-hub/hub.json'), '{ cut')
  ;(await opened(t, b)).db.close()
  writeBackToFiles({ at: b.at, kinds: b.kinds, log: quiet().log })
  assert.deepEqual([readFileSync(b.path('dominus/approvals/1001-push.json'), 'utf8'), readFileSync(b.path('agent-hub/hub.json'), 'utf8')], ['{ cut', '{ cut'])
})

test('a database that is newer, damaged or still open is not written back', async t => {
  const b = box(t)
  const had = b.files()
  const { db } = await opened(t, b)
  assert.throws(() => writeBackToFiles({ at: b.at, kinds: b.kinds, log: quiet().log }), /locked/)
  db.close()
  writeFileSync(b.at.database, 'hello')
  assert.throws(() => writeBackToFiles({ at: b.at, kinds: b.kinds, log: quiet().log }), CantMove)
  const c = box(t)
  createDatabase(c.at.database, 99, 'CREATE TABLE later (a)').close()
  assert.equal(layoutOfData(c.at), 99)
  assert.throws(() => writeBackToFiles({ at: c.at, kinds: c.kinds, log: quiet().log }), /newer version/)
  assert.deepEqual(b.files(), had)
})

test('restoring a backup keeps what was there as a backup of its own, so it can be undone', async t => {
  const b = box(t)
  const { db } = await opened(t, b)
  const store = savedStore(db, b.kinds)
  const todos = store.whole(b.path('agent-hub/todos.json'))
  const { log } = quiet()
  todos?.write({ v: 1, items: ['then'] })
  const then = await backUp(db, b.at, log, Date.now() - 1000)
  todos?.write({ v: 1, items: ['now'] })
  db.close()
  const { backup, present } = await restoreBackup(undefined, { at: b.at, kinds: b.kinds, log })
  assert.equal(backup.name, then.name)
  const saved = async () => {
    const o = await opened(t, b)
    const r = savedStore(o.db, b.kinds).whole(b.path('agent-hub/todos.json'))?.read()
    closeQuietly(o.db)
    return r?.found && r.value
  }
  assert.deepEqual(await saved(), { v: 1, items: ['then'] })
  await restoreBackup(basename(present), { at: b.at, kinds: b.kinds, log })
  assert.deepEqual(await saved(), { v: 1, items: ['now'] })
})

test('a backup that is damaged or not there is refused, and nothing changes', async t => {
  const b = box(t)
  const { db } = await opened(t, b)
  const { log } = quiet()
  await assert.rejects(restoreBackup(undefined, { at: b.at, kinds: b.kinds, log }), /no backup yet/)
  await backUp(db, b.at, log)
  db.close()
  const had = readFileSync(b.at.database)
  writeFileSync(backupsIn(b.at)[0].path, 'hello')
  await assert.rejects(restoreBackup(undefined, { at: b.at, kinds: b.kinds, log }), /can’t be used/)
  await assert.rejects(restoreBackup('nope', { at: b.at, kinds: b.kinds, log }), /no backup nope/)
  assert.deepEqual(readFileSync(b.at.database), had)
})

test('while a command moves the data, no other command may, and one left by a crash is no bar', t => {
  const b = box(t)
  const letGo = holdData(b.at)
  assert.throws(() => holdData(b.at), CantMove)
  letGo()
  writeFileSync(b.at.busy, '999999999')
  holdData(b.at)()
  assert.equal(existsSync(b.at.busy), false)
})

test('an older database set aside twice over is not kept for ever', async t => {
  const b = box(t)
  for (let i = 0; i < 4; i++) {
    // ast-grep-ignore: await-in-loop
    const o = await openData({ at: b.at, kinds: b.kinds, log: quiet().log })
    if (o.in === 'database') o.db.close()
    writeBackToFiles({ at: b.at, kinds: b.kinds, log: quiet().log })
  }
  assert.equal(readdirSync(b.at.folder).filter(n => n.includes('rolled-back')).length, 2)
  assert.equal(readdirSync(b.at.backups).filter(n => n.startsWith('files-')).length, 2)
})

test('a backup from before a rollback comes back as it was, without what the files say since', async t => {
  const b = box(t)
  const { log } = quiet()
  const { db } = await opened(t, b)
  const store = savedStore(db, b.kinds)
  store.whole(b.path('agent-hub/todos.json'))?.write({ v: 1, items: [{ id: 'one', title: 'Day one' }] })
  const day1 = await backUp(db, b.at, log)
  db.close()
  writeBackToFiles({ at: b.at, kinds: b.kinds, log })
  b.write('agent-hub/todos.json', { v: 1, items: [{ id: 'one', title: 'Day two' }, { id: 'three', title: 'Day three' }] })
  ;(await opened(t, b)).db.close()
  await restoreBackup(day1.name, { at: b.at, kinds: b.kinds, log })
  const o = await opened(t, b)
  const after = savedStore(o.db, b.kinds)
  assert.equal(lateFiles({ at: b.at, db: o.db, store: after, kinds: b.kinds, log }).sweep({ isThorough: true }).differ, 0)
  assert.deepEqual(after.whole(b.path('agent-hub/todos.json'))?.read(), { found: true, value: { v: 1, items: [{ id: 'one', title: 'Day one' }] } })
})

test('going back says how many records two versions changed, and where the older ones are', async t => {
  const b = box(t)
  const { db } = await opened(t, b)
  savedStore(db, b.kinds).folder(b.path('dominus/notes'))?.write('old.json', { title: 'Mine' })
  db.close()
  b.write('dominus/notes/old.json', { title: 'Theirs' })
  const { differences, copies } = writeBackToFiles({ at: b.at, kinds: b.kinds, log: quiet().log })
  assert.equal(differences, 1)
  assert.deepEqual([b.read('dominus/notes/old.json'), parsed(`${copies}/notes/old.json`)], [{ title: 'Mine' }, { title: 'Theirs' }])
})

test('a damaged database counts as one an older version can’t open, so nothing is switched before it is mended', t => {
  const b = box(t)
  b.write('dominus/dominus.db', 'hello')
  assert.ok(layoutOfData(b.at) > 0)
  assert.throws(() => writeBackToFiles({ at: b.at, kinds: b.kinds, log: quiet().log }), /damaged/)
})
