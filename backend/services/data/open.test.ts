import assert from 'node:assert/strict'
import { existsSync, readFileSync, readdirSync, renameSync, rmSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import { test } from 'node:test'
import { createDatabase, openDatabase } from '../../core/database.ts'
import { backUp, backupsIn } from './backups.ts'
import { box, closeQuietly, opened, quiet } from './old-state.test.ts'
import { openData } from './open.ts'
import { Fact, factOf } from './restored.ts'
import { savedStore } from './store.ts'

const NFS = 0x6969
const isRoot = process.getuid?.() === 0
const world = (b: ReturnType<typeof box>) => ({ at: b.at, kinds: b.kinds, log: quiet().log })

test('a second start opens the database and reads the old files no more', async t => {
  const b = box(t)
  const first = await opened(t, b)
  savedStore(first.db, b.kinds).whole(b.path('agent-hub/todos.json'))?.write({ v: 1, items: [] })
  first.db.close()
  const again = await opened(t, b)
  assert.equal(again.imported, undefined)
  assert.deepEqual(savedStore(again.db, b.kinds).whole(b.path('agent-hub/todos.json'))?.read(), { found: true, value: { v: 1, items: [] } })
})

test('on a network drive Dominus stays on its files, and writes no database', async t => {
  const b = box(t)
  const had = b.files()
  const o = await openData({ ...world(b), fsType: () => NFS })
  assert.equal(o.in, 'files')
  assert.match('why' in o ? o.why : '', /network drive/)
  assert.deepEqual([b.files(), existsSync(b.at.database)], [had, false])
})

test('in a folder it can’t write, Dominus stays on its files', { skip: isRoot && 'root writes everywhere' }, async t => {
  const b = box(t)
  b.forbid(b.at.folder, 0o500)
  const had = b.files()
  assert.equal((await openData(world(b))).in, 'files')
  assert.deepEqual(b.files(), had)
})

test('a database from a newer version is refused, and not one byte of it changes', async t => {
  const b = box(t)
  createDatabase(b.at.database, 99, 'CREATE TABLE later (a)').close()
  const had = readFileSync(b.at.database)
  const o = await openData(world(b))
  assert.equal(o.in, 'nothing')
  assert.match('why' in o ? o.why : '', /newer version of Dominus\. Update Dominus/)
  assert.deepEqual(readFileSync(b.at.database), had)
  assert.deepEqual(readdirSync(b.at.folder).filter(n => n.startsWith('dominus.db')), ['dominus.db'])
})

test('a folder it can write but a database it can’t open gives a reason, never the old files', { skip: isRoot && 'root opens everything' }, async t => {
  const b = box(t)
  ;(await opened(t, b)).db.close()
  b.forbid(b.at.database, 0)
  const o = await openData(world(b))
  assert.equal(o.in, 'nothing')
  assert.match('why' in o ? o.why : '', /couldn’t be opened.*still there/)
})

test('two starts at once: one imports, the other waits until it lets go and then finds everything', async t => {
  const b = box(t)
  const first = await opened(t, b)
  let isFree = false
  const second = opened(t, b)
  void second.then(() => assert.ok(isFree, 'both had the database open'))
  const tooSoon = await openData({ ...world(b), waitMs: 60 })
  assert.match('why' in tooSoon ? tooSoon.why : '', /still finishing something/, 'one that waits too long gives up and says so')
  isFree = true
  first.db.close()
  const { db, imported } = await second
  assert.equal(imported, undefined)
  assert.equal(savedStore(db, b.kinds).counts().get('todos'), 7)
})

const DAMAGE: [string, (path: string) => void][] = [
  ['cut short', path => writeFileSync(path, readFileSync(path).subarray(0, 5000))],
  ['overwritten in the middle', path => writeFileSync(path, readFileSync(path).fill(0x5a, 100, 20_000))],
  ['not a database', path => writeFileSync(path, 'hello')],
  ['empty', path => writeFileSync(path, '')],
]

for (const [how, damage] of DAMAGE)
  test(`a database that is ${how} is kept aside, and the newest backup that is well comes back`, async t => {
    const b = box(t)
    const { db } = await opened(t, b)
    const store = savedStore(db, b.kinds)
    const todos = b.path('agent-hub/todos.json')
    store.whole(todos)?.write({ v: 1, items: ['backed up'] })
    await backUp(db, b.at, quiet().log, 1_000_000)
    await backUp(db, b.at, quiet().log, 2_000_000)
    store.whole(todos)?.write({ v: 1, items: ['later'] })
    db.close()
    writeFileSync(backupsIn(b.at)[0].path, 'also damaged')
    damage(b.at.database)
    const damaged = readFileSync(b.at.database)
    const back = await opened(t, b)
    assert.equal(back.backup?.name, backupsIn(b.at)[1].name)
    const told = JSON.parse(factOf(back.db, Fact.Restored) ?? 'null')
    assert.equal(told.at, backupsIn(b.at)[1].at)
    assert.deepEqual(readFileSync(told.damaged), damaged)
    assert.deepEqual(savedStore(back.db, b.kinds).whole(todos)?.read(), { found: true, value: { v: 1, items: ['backed up'] } })
  })

test('with no backup, a damaged database is kept aside and the old files go in again', async t => {
  const b = box(t)
  ;(await opened(t, b)).db.close()
  writeFileSync(b.at.database, 'hello')
  const o = await opened(t, b)
  assert.deepEqual([o.backup, JSON.parse(factOf(o.db, Fact.Restored) ?? '{}').at], [undefined, null])
  assert.equal(o.imported?.counts.get('todos'), 7)
})

test('a database that is gone comes back from its backup, not from the files of long ago', async t => {
  const b = box(t)
  const { db } = await opened(t, b)
  savedStore(db, b.kinds).whole(b.path('agent-hub/todos.json'))?.write({ v: 1, items: ['later'] })
  await backUp(db, b.at, quiet().log)
  db.close()
  rmSync(b.at.database)
  const o = await opened(t, b)
  assert.ok(o.backup)
  assert.deepEqual(savedStore(o.db, b.kinds).whole(b.path('agent-hub/todos.json'))?.read(), { found: true, value: { v: 1, items: ['later'] } })
})

test('what was committed before a kill is there after it, and what was not is gone whole', async t => {
  const b = box(t)
  const { db } = await opened(t, b)
  const store = savedStore(db, b.kinds)
  const [todos, notes] = [b.path('agent-hub/todos.json'), b.path('dominus/notes')]
  store.whole(todos)?.write({ v: 1, items: ['saved'] })
  assert.throws(() =>
    store.together(() => {
      store.whole(todos)?.write({ v: 1, items: ['half'] })
      store.folder(notes)?.write('n.json', { title: 'half' })
      throw new Error('cut')
    }),
  /cut/)
  assert.deepEqual(store.whole(todos)?.read(), { found: true, value: { v: 1, items: ['saved'] } })
  assert.deepEqual(store.folder(notes)?.names().includes('n.json'), false)
  renameSync(`${b.at.database}-wal`, join(b.root, 'kept-wal'))
  writeFileSync(join(b.root, 'copy.db'), readFileSync(b.at.database))
  renameSync(join(b.root, 'kept-wal'), join(b.root, 'copy.db-wal'))
  const copy = openDatabase(join(b.root, 'copy.db'))
  t.after(() => closeQuietly(copy))
  assert.deepEqual(savedStore(copy, b.kinds).whole(todos)?.read(), { found: true, value: { v: 1, items: ['saved'] } })
})

test('the last five backups stay', async t => {
  const b = box(t)
  const { db } = await opened(t, b)
  for (let i = 1; i <= 7; i++) {
    // ast-grep-ignore: await-in-loop
    await backUp(db, b.at, quiet().log, i * 1_000_000)
  }
  assert.deepEqual(backupsIn(b.at).map(x => x.name), ['015640000', '014000000', '012320000', '010640000', '005000000'].map(at => `dominus-19700101-${at}.db`))
  assert.deepEqual(readdirSync(b.at.backups).filter(n => n.endsWith('.tmp')), [])
  const check = new DatabaseSync(backupsIn(b.at)[0].path, { readOnly: true })
  assert.equal(check.prepare("SELECT count(*) AS n FROM records WHERE kind = 'todos'").get()?.n, 7)
  check.close()
})

const approvalsIn = (b: ReturnType<typeof box>, db: Parameters<typeof savedStore>[0]) => {
  const f = savedStore(db, b.kinds).folder(b.path('dominus/approvals'))
  return Object.fromEntries((f?.names() ?? []).map(name => {
    const r = f?.read(name)
    return [name, r?.found ? (r.value as { status: string; result?: { isCutOff?: boolean; message?: string } }) : null]
  }))
}

for (const how of ['a backup', 'the old files'])
  test(`an approval that comes back from ${how} may have been sent, so nothing sends it again without the user`, async t => {
    const b = box(t)
    b.write('dominus/approvals/1003-retry.json', { id: '1003-retry', kind: 'retry', status: 'scheduled', running: { pid: 1 } })
    const { db } = await opened(t, b)
    if (how === 'a backup') await backUp(db, b.at, quiet().log)
    db.close()
    writeFileSync(b.at.database, 'hello')
    const o = await opened(t, b)
    const now = approvalsIn(b, o.db)
    for (const name of ['1001-push.json', '1003-retry.json']) {
      assert.deepEqual([now[name]?.status, now[name]?.result?.isCutOff], ['failed', true], name)
      assert.match(now[name]?.result?.message ?? '', /may have been sent already/)
    }
    assert.equal(now['1002-reply.json']?.status, 'done')
  })

test('when neither a backup nor the old files can be used after damage, Dominus says so and does not run on what is old', async t => {
  const b = box(t)
  ;(await opened(t, b)).db.close()
  writeFileSync(b.at.database, 'hello')
  const fails = (name: string) => {
    if (name === 'database made') throw new Error('no room')
  }
  const first = await openData({ ...world(b), step: fails })
  assert.match('why' in first ? `${first.in} ${first.why}` : '', /^nothing .*no room/)
  const again = await openData({ ...world(b), step: fails })
  assert.equal(again.in, 'nothing', 'at the next start too')
  assert.equal(approvalsIn(b, (await opened(t, b)).db)['1001-push.json']?.status, 'failed')
})

test('a backup that is only busy is waited for, not passed over for the files of long ago', async t => {
  const b = box(t)
  const { db } = await opened(t, b)
  savedStore(db, b.kinds).whole(b.path('agent-hub/todos.json'))?.write({ v: 1, items: ['later'] })
  const { path } = await backUp(db, b.at, quiet().log)
  db.close()
  writeFileSync(b.at.database, 'hello')
  const busy = openDatabase(path)
  assert.equal((await openData(world(b))).in, 'nothing')
  busy.close()
  const o = await opened(t, b)
  assert.ok(o.backup)
  assert.deepEqual(savedStore(o.db, b.kinds).whole(b.path('agent-hub/todos.json'))?.read(), { found: true, value: { v: 1, items: ['later'] } })
})

for (const at of ['marked stale', 'damaged set aside'])
  test(`a start that is cut off while it mends a damaged database, once it is ${at}, never takes the old files for new`, async t => {
    const b = box(t)
    ;(await opened(t, b)).db.close()
    writeFileSync(b.at.database, 'hello')
    const died = await openData({ ...world(b), step: name => {
      if (name === at) throw new Error('cut off')
    } }).then(o => o.in, (err: Error) => err.message)
    assert.match(died, /cut off|nothing/)
    assert.equal(approvalsIn(b, (await opened(t, b)).db)['1001-push.json']?.status, 'failed')
  })

test('a mark left beside a database that opens is dropped, so it says nothing about a later one', async t => {
  const b = box(t)
  const { db } = await opened(t, b)
  await backUp(db, b.at, quiet().log)
  db.close()
  writeFileSync(b.at.filesRule, '')
  ;(await opened(t, b)).db.close()
  assert.equal(existsSync(b.at.filesRule), false)
  rmSync(b.at.database)
  assert.ok((await opened(t, b)).backup, 'the old files came back in place of the backup')
})
