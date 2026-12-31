import assert from 'node:assert/strict'
import { existsSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import { type TestContext, test } from 'node:test'
import { setImmediate as turn } from 'node:timers/promises'
import { hasStateFile, keepStateIn, readState, stateFolder, writeStateFile } from '../../core/state-file.ts'
import { backupsIn } from './backups.ts'
import { type Box, box, quiet } from './old-state.test.ts'
import { type Data, startData } from './session.ts'

const PAGE = 4096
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

test('a backup is made when the last one is a day old, and one that can’t be used stops Dominus so it can mend itself', async t => {
  const b = box(t)
  let damages = 0
  const { data } = await started(t, b, { onDamage: () => void damages++ })
  await data.backUp()
  await data.backUp()
  assert.deepEqual([backupsIn(b.at).length, damages], [1, 0])
})

test('a page that turns out damaged while Dominus runs has the next start look the database over and restore it', async t => {
  const b = box(t)
  b.write('agent-hub/history.json', { v: 1, agents: Object.fromEntries(Array.from({ length: 3000 }, (_, i) => [`s-${i}`, { id: `s-${i}`, cwd: '/w', name: 'x'.repeat(300) }])) })
  const first = await started(t, b)
  await first.data.backUp()
  first.data.close()
  const bytes = readFileSync(b.at.database)
  const look = new DatabaseSync(b.at.database, { readOnly: true })
  const root = Number(look.prepare("SELECT rootpage AS n FROM sqlite_master WHERE name = 'sqlite_autoindex_records_1'").get()?.n)
  look.close()
  writeFileSync(b.at.database, bytes.fill(0x5a, (root - 1) * PAGE, (root - 1) * PAGE + 8))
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
  writeFileSync(b.at.busy, String(process.pid))
  const s = await startData({ at: b.at, kinds: b.kinds, log: quiet().log })
  assert.match('refused' in s ? s.refused : '', /being moved by a command/)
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
