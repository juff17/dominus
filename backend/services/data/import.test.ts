import assert from 'node:assert/strict'
import { spawn, spawnSync } from 'node:child_process'
import { once } from 'node:events'
import { existsSync, mkdirSync, readFileSync, readdirSync, statSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { test } from 'node:test'
import { fileURLToPath } from 'node:url'
import type { Database } from '../../core/database.ts'
import { backUp } from './backups.ts'
import type { Work } from './crash.test.ts'
import { exportTo } from './export.ts'
import { type Box, NAMES, box, filesUnder, opened, quiet } from './old-state.test.ts'
import { savedStore } from './store.ts'

const CRASH = fileURLToPath(new URL('./crash.test.ts', import.meta.url))
const isRoot = process.getuid?.() === 0

const exported = (b: Box, db: Database, to = join(b.root, 'out')): string => {
  exportTo(to, { store: savedStore(db, b.kinds), kinds: b.kinds, log: quiet().log })
  return to
}
const inExport = (name: string): string => name.replace(/^agent-hub\/(?:monitors\/|tickets\/|log-center\/)?|^dominus\//, '')
const parsed = (text: string, name: string): unknown => (name.endsWith('.jsonl') ? text.trim().split('\n').map(l => JSON.parse(l)) : text === '' ? '' : JSON.parse(text))

test('every kind of file goes in and comes out as it was, down to entries no version understands', async t => {
  const b = box(t)
  const { db, imported } = await opened(t, b)
  assert.deepEqual(imported?.troubles, [])
  const out = exported(b, db)
  assert.deepEqual(Object.keys(filesUnder(out)).sort(), NAMES.map(inExport).sort())
  for (const name of NAMES) assert.deepEqual(parsed(readFileSync(join(out, inExport(name)), 'utf8'), name), parsed(readFileSync(b.path(name), 'utf8'), name), name)
  assert.equal(statSync(join(out, 'reviewed', 's-1')).mtimeMs, statSync(b.path('agent-hub/reviewed/s-1')).mtimeMs, 'when an agent was seen')
})

test('the import counts what each file holds', async t => {
  const { imported } = await opened(t, box(t))
  const n = Object.fromEntries(imported?.counts ?? [])
  assert.deepEqual([n.todos, n.notes, n.approvals, n.sent, n['approval-history'], n.reviewed, n['close-picks']], [7, 2, 2, 2, 4, 2, 3])
})

test('the old files are neither changed, moved nor removed, and a copy of them is kept', async t => {
  const b = box(t)
  const had = b.files()
  const { db } = await opened(t, b)
  db.close()
  assert.deepEqual(b.files(), had)
  const [copy, ...more] = readdirSync(b.at.backups)
  assert.deepEqual(more, [])
  assert.equal(readFileSync(join(b.at.backups, copy, 'todos', 'todos.json'), 'utf8'), readFileSync(b.path('agent-hub/todos.json'), 'utf8'))
})

test('only the user can read the database, its log, its backups and an export', async t => {
  const b = box(t)
  const { db } = await opened(t, b)
  savedStore(db, b.kinds).folder(b.path('dominus/notes'))?.write('n.json', { title: 'x' })
  exported(b, db)
  const open = Object.keys(filesUnder(b.root)).filter(name => /^dominus\/(?:dominus\.db|data-)|^out\//.test(name) && (statSync(b.path(name)).mode & 0o077) !== 0)
  assert.deepEqual(open, [])
  assert.ok(existsSync(`${b.at.database}-wal`), 'the log was looked at too')
})

test('a damaged, empty or missing file is named and copied aside, and the rest still goes in', async t => {
  const b = box(t)
  writeFileSync(b.path('agent-hub/history.json'), '{ "v": 1, "agents": {')
  writeFileSync(b.path('agent-hub/todos.json'), '')
  writeFileSync(b.path('dominus/approvals/1001-push.json'), '\0\0\0')
  writeFileSync(b.path('dominus/approvals/log.jsonl'), '{"kind":"push"}\n{"kind":\n{"kind":"retry"}\n')
  mkdirSync(b.path('agent-hub/approval-history.json.d'))
  const had = b.files()
  const { db, imported } = await opened(t, b)
  assert.deepEqual(imported?.troubles.map(x => x.path).sort(), ['agent-hub/history.json', 'agent-hub/todos.json', 'dominus/approvals/1001-push.json', 'dominus/approvals/log.jsonl'].map(b.path).sort())
  for (const { path, copy } of imported?.troubles ?? []) assert.equal(readFileSync(copy, 'utf8'), readFileSync(path, 'utf8'), path)
  assert.deepEqual(b.files(), had)
  const store = savedStore(db, b.kinds)
  assert.equal(store.whole(b.path('agent-hub/history.json'))?.read().found, false)
  assert.equal(store.lines(b.path('dominus/approvals/log.jsonl'))?.read().length, 2)
  assert.deepEqual(store.folder(b.path('dominus/approvals'))?.names(), ['1002-reply.json'])
  assert.equal(store.counts().get('approval-history'), 4)
})

test('a file or folder this user can’t read is named, and the rest still goes in', { skip: isRoot && 'root reads everything' }, async t => {
  const b = box(t)
  b.forbid(b.path('agent-hub/todos.json'), 0)
  b.forbid(b.path('dominus/approvals'), 0)
  const { db, imported } = await opened(t, b)
  assert.deepEqual(imported?.troubles.map(x => x.path), [b.path('agent-hub/todos.json'), b.path('dominus/approvals'), b.path('dominus/approvals/log.jsonl')])
  assert.equal(savedStore(db, b.kinds).counts().get('notes'), 2)
})

test('a huge history goes in whole', async t => {
  const b = box(t)
  const agents = Object.fromEntries(Array.from({ length: 20_000 }, (_, i) => [`s-${i}`, { id: `s-${i}`, cwd: `/w/${i}`, name: `agent ${i} ${'x'.repeat(400)}`, startedAt: i }]))
  b.write('agent-hub/history.json', { v: 1, agents })
  const { db, imported } = await opened(t, b)
  assert.equal(imported?.counts.get('history'), 20_001)
  assert.deepEqual(savedStore(db, b.kinds).whole(b.path('agent-hub/history.json'))?.read(), { found: true, value: { v: 1, agents } })
})

test('no old files at all gives an empty database, not an error', async t => {
  const b = box(t, { isEmpty: true })
  const { db, imported } = await opened(t, b)
  assert.deepEqual([imported?.troubles, savedStore(db, b.kinds).counts().size], [[], 0])
})

async function crashed(b: Box, what: Work, dieAt?: number): Promise<{ steps: string[]; signal: string | null }> {
  const child = spawn(process.execPath, [CRASH], { env: { ...b.env, DATA_CRASH: JSON.stringify({ do: what, at: b.at, kinds: b.kinds, dieAt }) }, stdio: ['ignore', 'pipe', 'inherit'] })
  let out = ''
  child.stdout.on('data', d => (out += d))
  const [, signal] = await once(child, 'close')
  return { steps: out.split('\n').filter(Boolean), signal }
}

const inBatches = async (n: number, work: (i: number) => Promise<void>): Promise<void> => {
  let next = 1
  await Promise.all(Array.from({ length: 6 }, async () => {
    for (let i = next++; i <= n; i = next++) {
      // ast-grep-ignore: await-in-loop
      await work(i)
    }
  }))
}

test('an import killed at any step leaves the old files whole, and the next start imports everything', { timeout: 60_000 }, async t => {
  const whole = box(t)
  const { steps } = await crashed(whole, 'import')
  assert.ok(steps.length > whole.kinds.length + 5, `only ${steps.length} steps`)
  await inBatches(steps.length, async i => {
    const b = box(t)
    const had = b.files()
    assert.equal((await crashed(b, 'import', i)).signal, 'SIGKILL')
    assert.deepEqual(b.files(), had, steps[i - 1])
    assert.equal(existsSync(b.at.database), i >= steps.indexOf('renamed') + 1, `after ${steps[i - 1]}`)
    const { db } = await opened(t, b)
    assert.equal(savedStore(db, b.kinds).counts().get('approval-history'), 4, steps[i - 1])
    assert.equal(existsSync(b.at.importing), false)
    db.close()
  })
})

test('writing back to files, killed at any step, loses nothing: the database stays the one that counts until it is done', { timeout: 60_000 }, async t => {
  const prepared = async (): Promise<Box> => {
    const b = box(t)
    const { db } = await opened(t, b)
    const store = savedStore(db, b.kinds)
    store.whole(b.path('agent-hub/todos.json'))?.write({ v: 1, items: [{ id: 'new', title: 'Added since' }] })
    store.folder(b.path('dominus/approvals'))?.remove('1001-push.json')
    db.close()
    return b
  }
  const { steps } = await crashed(await prepared(), 'write back')
  await inBatches(steps.length, async i => {
    const b = await prepared()
    assert.equal((await crashed(b, 'write back', i)).signal, 'SIGKILL')
    const { db } = await opened(t, b)
    const store = savedStore(db, b.kinds)
    const todos = store.whole(b.path('agent-hub/todos.json'))?.read()
    assert.deepEqual(todos?.found && todos.value, { v: 1, items: [{ id: 'new', title: 'Added since' }] }, steps[i - 1])
    assert.deepEqual(store.folder(b.path('dominus/approvals'))?.names(), ['1002-reply.json'], steps[i - 1])
    db.close()
  })
})

for (const [work, how] of [['restore', 'a restore the user asked for'], ['start', 'a start that mends a damaged database']] as const)
  test(`${how}, killed at any step, never brings the old files back nor lets a sent approval go out again`, { timeout: 60_000 }, async t => {
    const todos = 'agent-hub/todos.json'
    const prepared = async (): Promise<Box> => {
      const b = box(t)
      const { db } = await opened(t, b)
      const store = savedStore(db, b.kinds)
      store.whole(b.path(todos))?.write({ v: 1, items: [{ id: 'then', title: 'Backed up' }] })
      await backUp(db, b.at, quiet().log, Date.now() - 1000)
      store.whole(b.path(todos))?.write({ v: 1, items: [{ id: 'now', title: 'Since the backup' }] })
      store.folder(b.path('dominus/approvals'))?.write('1001-push.json', { id: '1001-push', kind: 'push', status: 'done' })
      db.close()
      if (work === 'start') writeFileSync(b.at.database, 'hello')
      return b
    }
    const { steps } = await crashed(await prepared(), work)
    assert.ok(steps.length >= 4, steps.join())
    await inBatches(steps.length, async i => {
      const b = await prepared()
      assert.equal((await crashed(b, work, i)).signal, 'SIGKILL')
      const { db } = await opened(t, b)
      const store = savedStore(db, b.kinds)
      const saved = store.whole(b.path(todos))?.read()
      const push = store.folder(b.path('dominus/approvals'))?.read('1001-push.json')
      const id = saved?.found && (saved.value as { items: { id: string }[] }).items[0].id
      assert.ok(id === 'then' || (work === 'restore' && id === 'now'), `after ${steps[i - 1]} the todos are ${id}`)
      assert.equal(push?.found && (push.value as { status: string }).status, id === 'now' ? 'done' : 'failed', steps[i - 1])
      db.close()
    })
  })

test('a disk that fills up while the files are written back leaves the database the one that counts', async t => {
  const b = box(t)
  const { db } = await opened(t, b)
  const items = [{ id: 'new', title: 'x'.repeat(200_000) }]
  savedStore(db, b.kinds).whole(b.path('agent-hub/todos.json'))?.write({ v: 1, items })
  db.close()
  const r = spawnSync('bash', ['-c', 'ulimit -f 150; exec "$0" "$1"', process.execPath, CRASH], { env: { ...b.env, DATA_CRASH: JSON.stringify({ do: 'write back', at: b.at, kinds: b.kinds }) }, encoding: 'utf8' })
  assert.notEqual(r.status, 0, 'the disk never filled up, so this shows nothing')
  assert.deepEqual([existsSync(b.at.database), existsSync(b.at.filesRule)], [true, false])
  const saved = savedStore((await opened(t, b)).db, b.kinds).whole(b.path('agent-hub/todos.json'))?.read()
  assert.deepEqual(saved?.found && saved.value, { v: 1, items })
})

for (const blocks of [8, 32, 64])
  test(`a disk that fills up after ${blocks} KB leaves the old files whole and in use`, async t => {
    const b = box(t)
    const had = b.files()
    const r = spawnSync('bash', ['-c', `ulimit -f ${blocks}; exec "$0" "$1"`, process.execPath, CRASH], { env: { ...b.env, DATA_CRASH: JSON.stringify({ do: 'import', at: b.at, kinds: b.kinds }) }, encoding: 'utf8' })
    assert.notEqual(r.status, 0, 'the disk never filled up, so this shows nothing')
    assert.deepEqual([b.files(), existsSync(b.at.database)], [had, false])
    const { db } = await opened(t, b)
    assert.equal(savedStore(db, b.kinds).counts().get('todos'), 7)
  })
