import assert from 'node:assert/strict'
import { chmodSync, existsSync, mkdirSync, readFileSync, rmSync, utimesSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import { type TestContext, test } from 'node:test'
import { setImmediate as turn } from 'node:timers/promises'
import { hasStateFile, keepStateIn, readState, stateFolder, writeStateFile } from '../../core/state-file.ts'
import { approvalHistory } from '../approvals/history.ts'
import { collection } from '../logs/store.ts'
import { draftStore } from '../tickets/drafts.ts'
import { backupsIn } from './backups.ts'
import { type Box, box, opened, quiet } from './old-state.test.ts'
import { holdData } from './moving.ts'
import { oldWatchers } from './old-watchers.ts'
import { type Data, startData } from './session.ts'
import { savedStore } from './store.ts'

const PAGE = 4096
const HOUR_MS = 3600_000
type Told = [string, string][]

async function started(t: TestContext, b: Box, more: Parameters<typeof startData>[0] = {}): Promise<{ data: Data; told: Told }> {
  const s = await startData({ at: b.at, kinds: b.kinds, log: quiet().log, watchers: () => [], ...more })
  if ('refused' in s) throw new Error(s.refused)
  t.after(() => {
    s.data.close()
    keepStateIn(null)
  })
  const told: Told = []
  s.data.tell((title, message) => void told.push([title, message]))
  return { data: s.data, told }
}

test('once it is open, everything that reads and saves state goes to the database, and once it has closed a late save fails rather than change an old file', async t => {
  const b = box(t)
  const todos = b.path('agent-hub/todos.json')
  const had = readFileSync(todos, 'utf8')
  const { data, told } = await started(t, b)
  writeStateFile(todos, { v: 1, items: [] })
  assert.deepEqual([readState(todos), readFileSync(todos, 'utf8'), told], [{ found: true, value: { v: 1, items: [] } }, had, []])
  assert.equal(hasStateFile(b.path('agent-hub/hub.json')), true)
  data.close()
  assert.throws(() => writeStateFile(todos, { v: 1, items: ['late'] }), /not open/)
  assert.equal(readFileSync(todos, 'utf8'), had)
})

test('files that could not be read are told by name, and only when they are found', async t => {
  const b = box(t)
  writeFileSync(b.path('agent-hub/todos.json'), '{')
  const first = await started(t, b)
  assert.deepEqual(first.told.map(([title, message]) => [title, message.includes(b.path('agent-hub/todos.json'))]), [['A saved file couldn’t be read', true]])
  first.data.close()
  const again = await started(t, b)
  assert.deepEqual(again.told, [])
  assert.deepEqual(again.data.facts().unread.map(u => u.path), [b.path('agent-hub/todos.json')], 'it is still listed')
})

test('what two versions changed is told once, also after a restart, and again when there is more', async t => {
  const b = box(t)
  const { data, told } = await started(t, b)
  const both = (name: string) => {
    const was = b.read(`dominus/notes/${name}`) as object
    stateFolder(b.path('dominus/notes')).write(name, { ...was, title: 'Mine' })
    b.write(`dominus/notes/${name}`, { ...was, title: 'Theirs' })
  }
  both('old.json')
  data.check()
  data.check()
  assert.equal(told.length, 1)
  assert.match(told[0][1], /changed notes after your data had moved/)
  data.close()
  const again = await started(t, b)
  assert.deepEqual(again.told, [])
  both('1764851200123456789-1.json')
  again.data.check()
  assert.equal(again.told.length, 1)
})

test('a record that leaves the list of what two versions changed is no news, and a new one still is', async t => {
  const b = box(t)
  const notes = () => stateFolder(b.path('dominus/notes'))
  const [first, second, third] = ['old.json', '1764851200123456789-1.json', '1764851200123456789-2.json']
  b.write(`dominus/notes/${third}`, { title: 'A third', message: 'm' })
  const { data, told } = await started(t, b)
  const both = (name: string) => {
    const was = b.read(`dominus/notes/${name}`) as object
    notes().write(name, { ...was, title: 'Mine' })
    b.write(`dominus/notes/${name}`, { ...was, title: 'Theirs' })
  }
  both(first)
  both(second)
  data.check()
  notes().remove(first)
  data.check()
  assert.deepEqual(data.facts().differences.map(d => d.id), [second])
  assert.equal(told.length, 1, 'told again though nothing new was found')
  both(third)
  data.check()
  assert.equal(told.length, 2)
})

test('while an older watcher runs, each approval that changes is written to its file; after it ends, no more', async t => {
  const b = box(t)
  let pids = [123]
  const { data } = await started(t, b, { watchers: () => pids })
  const approvals = stateFolder(b.path('dominus/approvals'))
  approvals.write('2000-new.json', { id: '2000-new' })
  data.sweep()
  assert.deepEqual(b.read('dominus/approvals/2000-new.json'), { id: '2000-new' }, 'one made before the watcher was found')
  approvals.write('1001-push.json', { id: '1001-push', status: 'done' })
  await turn()
  assert.deepEqual(b.read('dominus/approvals/1001-push.json'), { id: '1001-push', status: 'done' })
  approvals.remove('1002-reply.json')
  await turn()
  assert.equal(existsSync(b.path('dominus/approvals/1002-reply.json')), false)
  pids = []
  data.sweep()
  approvals.write('1001-push.json', { id: '1001-push', status: 'later' })
  await turn()
  assert.deepEqual(b.read('dominus/approvals/1001-push.json'), { id: '1001-push', status: 'done' })
})

test('a backup is made once the last one is a day old, not before', async t => {
  const b = box(t)
  let damages = 0
  const { data } = await started(t, b, { onDamage: () => void damages++ })
  await data.backUp()
  await data.backUp()
  assert.deepEqual([backupsIn(b.at).length, damages], [1, 0])
  const then = (Date.now() - 25 * HOUR_MS) / 1000
  utimesSync(backupsIn(b.at)[0].path, then, then)
  await turn()
  await data.backUp()
  assert.deepEqual([backupsIn(b.at).length, damages], [2, 0])
})

test('a new backup that turns out damaged is not kept, and stops Dominus once so it can mend itself', async t => {
  const b = box(t)
  b.write('agent-hub/history.json', { v: 1, agents: Object.fromEntries(Array.from({ length: 3000 }, (_, i) => [`s-${i}`, { id: `s-${i}`, cwd: '/w', name: 'x'.repeat(300) }])) })
  ;(await started(t, b)).data.close()
  breakAPage(b)
  let damages = 0
  const { data } = await started(t, b, { onDamage: () => void damages++ })
  await data.backUp()
  await data.backUp()
  assert.deepEqual([backupsIn(b.at), damages], [[], 1])
})

function breakAPage(b: Box): void {
  const bytes = readFileSync(b.at.database)
  const look = new DatabaseSync(b.at.database, { readOnly: true })
  const root = Number(look.prepare("SELECT rootpage AS n FROM sqlite_master WHERE name = 'sqlite_autoindex_records_1'").get()?.n)
  look.close()
  writeFileSync(b.at.database, bytes.fill(0x5a, (root - 1) * PAGE, (root - 1) * PAGE + 8))
}

test('a page that turns out damaged while Dominus runs has the next start look the database over and restore it', async t => {
  const b = box(t)
  b.write('agent-hub/history.json', { v: 1, agents: Object.fromEntries(Array.from({ length: 3000 }, (_, i) => [`s-${i}`, { id: `s-${i}`, cwd: '/w', name: 'x'.repeat(300) }])) })
  const first = await started(t, b)
  await first.data.backUp()
  first.data.close()
  breakAPage(b)
  let damages = 0
  const second = await started(t, b, { onDamage: () => void damages++ })
  const read = () => stateFolder(b.path('dominus/approvals')).read('1001-push.json')
  assert.throws(read, /malformed/)
  assert.throws(read, /malformed/)
  assert.deepEqual([damages, existsSync(b.at.suspect)], [1, true])
  second.data.close()
  const third = await started(t, b)
  assert.match(third.told[0]?.[0] ?? '', /restored from a backup/)
  const r = readState(b.path('agent-hub/history.json'))
  assert.equal(r.found && Object.keys((r.value as { agents: object }).agents).length, 3000)
  assert.equal(existsSync(b.at.suspect), false)
})

test('a command that moves the data keeps dominusd from opening it', async t => {
  const b = box(t)
  holdData(b.at)
  const s = await startData({ at: b.at, kinds: b.kinds, log: quiet().log })
  assert.match('refused' in s ? s.refused : '', /being moved by a command.*delete .*dominus\.db\.busy/)
  rmSync(b.at.busy)
  assert.equal(existsSync(join(b.at.folder, 'dominus.db')), false)
})

test('an approval an older watcher withdrew while Dominus was off is gone at its next start', async t => {
  const b = box(t)
  let pids = [123]
  const first = await started(t, b, { watchers: () => pids })
  first.data.sweep()
  first.data.close()
  rmSync(b.path('dominus/approvals/1001-push.json'))
  pids = []
  await started(t, b, { watchers: () => pids })
  assert.equal(stateFolder(b.path('dominus/approvals')).read('1001-push.json').found, false)
})

test('once no older watcher is left, an old approval file the user deletes takes nothing with it', async t => {
  const b = box(t)
  const first = await started(t, b)
  first.data.sweep()
  first.data.close()
  rmSync(b.path('dominus/approvals/1001-push.json'))
  await started(t, b)
  assert.equal(stateFolder(b.path('dominus/approvals')).read('1001-push.json').found, true)
})

const damage = (b: Box) => writeFileSync(b.at.database, 'hello')
const approval = (b: Box, id: string) => {
  const r = stateFolder(b.path('dominus/approvals')).read(`${id}.json`)
  return (r.found ? r.value : {}) as { status?: string; result?: { isCutOff?: boolean } }
}

for (const how of ['given to an older watcher', 'left by an older version that ran without a rollback'])
  test(`an approval only its file knows, ${how}, is not sent by itself after Dominus restored a backup`, async t => {
    const b = box(t)
    let pids = [123]
    const { data } = await started(t, b, { watchers: () => pids })
    await data.backUp()
    const scheduled = { id: '3001-later', kind: 'retry', status: 'scheduled', at: 1 }
    if (how.startsWith('given')) {
      stateFolder(b.path('dominus/approvals')).write('3001-later.json', scheduled)
      data.sweep()
      pids = []
      data.sweep()
      stateFolder(b.path('dominus/approvals')).write('3001-later.json', { ...scheduled, status: 'done' })
    }
    data.close()
    if (how.startsWith('left')) b.write('dominus/approvals/3001-later.json', scheduled)
    assert.equal((b.read('dominus/approvals/3001-later.json') as { status: string }).status, 'scheduled')
    damage(b)
    const again = await started(t, b, { watchers: () => pids })
    assert.deepEqual([approval(b, '3001-later').status, approval(b, '3001-later').result?.isCutOff], ['failed', true])
    b.write('dominus/approvals/3002-new.json', { id: '3002-new', kind: 'retry', status: 'pending' })
    again.data.check()
    assert.equal(approval(b, '3002-new').status, 'pending', 'one made after the restore waits as usual')
  })

test('once the last older watcher has ended, its files say what the database says', async t => {
  const b = box(t)
  let pids = [123]
  const { data } = await started(t, b, { watchers: () => pids })
  data.sweep()
  pids = []
  stateFolder(b.path('dominus/approvals')).write('1001-push.json', { id: '1001-push', status: 'done' })
  data.sweep()
  assert.deepEqual(b.read('dominus/approvals/1001-push.json'), { id: '1001-push', status: 'done' })
})

test('a restore Dominus did by itself is told at a later start when the note could not be written, and told once', async t => {
  const b = box(t)
  const first = await started(t, b)
  await first.data.backUp()
  first.data.close()
  damage(b)
  const second = await startData({ at: b.at, kinds: b.kinds, log: quiet().log, watchers: () => [] })
  assert.ok('data' in second)
  second.data.tell(() => {
    throw new Error('no room')
  })
  second.data.close()
  const third = await started(t, b)
  assert.deepEqual(third.told.map(([title]) => title), ['Your data was restored from a backup'])
  third.data.close()
  assert.deepEqual((await started(t, b)).told, [])
})

test('damage found while running stops Dominus even when the mark for the next start can’t be written', async t => {
  const b = box(t)
  ;(await started(t, b)).data.close()
  breakAPage(b)
  let damages = 0
  await started(t, b, { onDamage: () => void damages++ })
  mkdirSync(b.at.suspect)
  assert.throws(() => stateFolder(b.path('dominus/approvals')).read('1001-push.json'), /malformed/)
  assert.equal(damages, 1)
})

test('backups that keep failing are told once, when the newest is two days old, and are listed until one works', { skip: process.getuid?.() === 0 && 'root writes everywhere' }, async t => {
  const b = box(t)
  const { data, told } = await started(t, b)
  await data.backUp()
  const [{ path }] = backupsIn(b.at)
  const then = (Date.now() - 49 * HOUR_MS) / 1000
  utimesSync(path, then, then)
  chmodSync(b.at.backups, 0o500)
  await data.backUp()
  await data.backUp()
  assert.deepEqual(told.map(([title]) => title), ['Dominus can’t back up your data'])
  assert.notEqual(data.facts().backupError, '')
  chmodSync(b.at.backups, 0o700)
  await data.backUp()
  assert.equal(data.facts().backupError, '')
  assert.equal(backupsIn(b.at).length, 2)
})

test('the side of the files the user keeps stays when the ticket drafts or saved log data are next saved', async t => {
  const b = box(t)
  const { data } = await started(t, b)
  const quietly = { warn: () => {}, error: () => {} }
  const names = ['watchers', 'reports', 'chats', 'comments'] as const
  const open = (name: string) => collection(b.path(`agent-hub/log-center/${name}.json`), v => v as { id: string; said?: string }, quietly)
  const lists = names.map(name => ({ name, list: open(name) }))
  const drafts = draftStore(b.path('agent-hub/tickets/drafts'))
  const draft = drafts.get('dabc123')
  assert.ok(draft)
  drafts.put({ ...draft, ask: 'Mine' })
  b.write('agent-hub/tickets/drafts/dabc123.json', { ...draft, ask: 'Theirs' })
  for (const { name, list } of lists) {
    const [first] = list.all()
    list.put({ ...first, said: 'Mine' })
    const was = b.read(`agent-hub/log-center/${name}.json`) as { items: { id: string }[] }
    b.write(`agent-hub/log-center/${name}.json`, { ...was, items: [{ ...first, said: 'Theirs' }, ...was.items.slice(1)] })
  }
  data.check()
  assert.equal(data.settle('files').n, 5)
  assert.equal(drafts.get('dabc123')?.ask, 'Theirs')
  for (const { list } of lists) list.put({ id: 'later' })
  drafts.put({ ...draft, id: 'dabc999' })
  assert.deepEqual(names.map(name => open(name).all()[0].said), names.map(() => 'Theirs'))
  assert.deepEqual([drafts.get('dabc123')?.ask, draftStore(b.path('agent-hub/tickets/drafts')).get('dabc123')?.ask], ['Theirs', 'Theirs'])
})

test('a move of the old approval history that is cut off leaves nothing half done, and the next start finishes it', async t => {
  const b = box(t)
  const first = await opened(t, b)
  const store = savedStore(first.db, b.kinds)
  t.after(() => keepStateIn(null))
  keepStateIn({
    ...store,
    together: fn =>
      store.together(() => {
        fn()
        throw new Error('disk is full')
      }),
  })
  const open = () => approvalHistory({ dir: b.path('dominus/approvals'), old: b.path('agent-hub/approval-history.json'), log: quiet().log })
  assert.equal(open().list().total, 0)
  assert.equal(store.counts().get('settled'), 1)
  first.db.close()
  const { db } = await opened(t, b)
  const again = savedStore(db, b.kinds)
  keepStateIn(again)
  const was = (b.read('agent-hub/approval-history.json') as { approvals: object[] }).approvals
  for (const past of [open(), open()]) assert.deepEqual(past.list().approvals, was)
  assert.equal(again.counts().get('settled'), 3, 'an approval has more than one record')
})

test('the version before the settled approvals takes none of them away: what it deletes comes back with the next update', async t => {
  const b = box(t)
  t.after(() => keepStateIn(null))
  const past = () => approvalHistory({ dir: b.path('dominus/approvals'), old: b.path('agent-hub/approval-history.json'), log: quiet().log })
  const list = b.read('agent-hub/approval-history.json') as { approvals: { id: string }[] }
  b.write('agent-hub/approval-history.json', { ...list, approvals: [...list.approvals, { ...list.approvals[0], id: '1002-reply', settledAt: 5 }] })
  const now = await opened(t, b)
  const store = savedStore(now.db, b.kinds)
  keepStateIn(store)
  const was = past().list()
  assert.deepEqual([was.total, was.approvals.at(-1)?.id, store.folder(b.path('dominus/approvals-settled'))?.read('1002-reply.json').found], [4, '1002-reply', false])
  now.db.close()
  const before = b.kinds.filter(k => k.name !== 'settled')
  const older = await opened(t, { ...b, kinds: before })
  const old = savedStore(older.db, before)
  const shown = old.whole(b.path('agent-hub/approval-history.json'))
  const r = shown?.read()
  assert.ok(r?.found)
  const { approvals } = r.value as typeof list
  assert.equal(approvals.length, 4, 'it shows less than before the update')
  shown?.write({ v: 1, approvals: approvals.filter(a => a.id === '1002-reply') })
  old.folder(b.path('dominus/approvals'))?.remove('1002-reply.json')
  older.db.close()
  const again = await opened(t, b)
  keepStateIn(savedStore(again.db, b.kinds))
  assert.deepEqual(past().list(), was)
})

test('what is handed over to a monitor is written to its file too while an older watcher runs', async t => {
  const b = box(t)
  const { data } = await started(t, b, { watchers: () => [123] })
  data.sweep()
  const file = b.path('agent-hub/monitors/handoffs.json')
  const was = b.read('agent-hub/monitors/handoffs.json') as object
  writeStateFile(file, { ...was, more: [{ at: 1, session: 's-2', isOpening: false, text: 'Mind the limits' }] })
  await turn()
  assert.deepEqual(b.read('agent-hub/monitors/handoffs.json'), { ...was, more: [{ at: 1, session: 's-2', isOpening: false, text: 'Mind the limits' }] })
})

const CMDLINES: [string, boolean][] = [
  ['node /v/0.5.0/backend/services/monitors/watchers/watch.ts https://x/pull/1', true],
  ['node /v/0.4.0/backend/services/watchers/watch.ts https://x/pull/1', true],
  ['node /v/0.4.0/backend/services/watchers/pr.ts', true],
  ['python3 /p/pr-babysit/scripts/watch_pr.py https://x/pull/1', true],
  ['node /v/0.6.0/backend/services/monitors/watchers/watch-cli.ts https://x/pull/1', false],
  ['vim notes/watch_pr.python', false],
]
test('watchers of versions that keep files are known by their command, and only those that save here', () => {
  const list = () => CMDLINES.map(([cmdline], i) => ({ pid: i + 1, ppid: 1, cmdline }) as unknown as ReturnType<NonNullable<Parameters<typeof oldWatchers>[1]>>[number])
  assert.deepEqual(oldWatchers('/here', list, () => true), CMDLINES.flatMap(([, isOld], i) => (isOld ? [i + 1] : [])))
  assert.deepEqual(oldWatchers('/here', list, (pid, folder) => pid === 2 && folder === '/here'), [2])
})
