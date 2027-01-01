import assert from 'node:assert/strict'
import { spawn } from 'node:child_process'
import { once } from 'node:events'
import { chmodSync, existsSync, mkdirSync, readFileSync, readdirSync, readlinkSync, rmSync, symlinkSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import { text } from 'node:stream/consumers'
import { test } from 'node:test'
import { openDatabase } from '../../backend/core/database.ts'
import { backUp } from '../../backend/services/data/backups.ts'
import { places } from '../../backend/services/data/places.ts'
import { CONF, REPO } from '../harness.mjs'
import { asker, until } from './ask.mjs'
import { client, world } from './world.mjs'

const PUSH = '1001-push-gizmo'
const DAEMON = join(CONF, 'daemon', 'dominusd.ts')

/** @param {import('node:test').TestContext} t */
async function standing(t) {
  const w = await world()
  t.after(() => w.close())
  const folder = join(w.env.XDG_STATE_HOME, 'dominus')
  const run = async (cmd, args) => {
    const child = spawn(cmd, args, { cwd: w.root, env: w.env, stdio: ['ignore', 'pipe', 'pipe'] })
    const [stdout, stderr, [status]] = await Promise.all([text(child.stdout), text(child.stderr), once(child, 'close')])
    return { stdout, stderr, status }
  }
  const cli = (...args) => run(join(CONF, 'bin', 'dominus'), args)
  const stop = async child => {
    const gone = once(child, 'exit')
    child.kill('SIGTERM')
    await gone
  }
  return { w, folder, database: join(folder, 'dominus.db'), run, cli, stop, approval: id => join(folder, 'approvals', `${id}.json`) }
}
const readJson = path => JSON.parse(readFileSync(path, 'utf8'))

test('the first start takes the files in, says nothing about it, and leaves them as they are', async t => {
  const { w, folder, database, cli, approval } = await standing(t)
  const had = readFileSync(approval(PUSH), 'utf8')
  const d = asker(await w.dominusd())
  const { body } = await d.get('/v1/data')
  assert.deepEqual([body.isInDatabase, body.path, body.unread, body.differences], [true, database, [], []])
  assert.equal(body.records.find(r => r.what === 'todos').n, readJson(w.env.TODO_FILE).items.length + 1)
  assert.deepEqual((await d.get('/v1/snapshot')).body.notes.map(n => n.file), ['note-1'], 'the user was told something')
  assert.equal((await d.call('DELETE', `/v1/proposals/${PUSH}`)).status, 204)
  assert.equal(readFileSync(approval(PUSH), 'utf8'), had)

  assert.deepEqual((await d.call('POST', '/v1/data/check')).body.problems, [])
  assert.equal((await d.call('POST', '/v1/data/export', { folder: join(w.root, 'by-api') })).status, 200)
  const said = await cli('data', 'check')
  assert.equal(said.status, 0, said.stderr)
  assert.match(said.stdout, /The data is well\./)
  const out = join(w.root, 'out')
  assert.match((await cli('data', 'export', out)).stdout, /^Wrote \d+ files to /)
  assert.equal(existsSync(join(out, 'approvals', `${PUSH}.json`)), false)
  assert.match((await cli('data', 'export', out)).stderr, /is not empty/)
  const refused = await Promise.all(['out', '/proc/nowhere/out', '/a\0b', w.env.TODO_FILE, join(w.env.TODO_FILE, 'x')].map(async to => (await d.call('POST', '/v1/data/export', { folder: to })).status))
  assert.deepEqual(refused, [422, 422, 422, 409, 422])
  assert.equal(existsSync(join(folder, 'dominus.db-wal')), true)
})

test('two dominusd that start at once on the old files: one serves, one leaves, and everything is there once', async t => {
  const { w, stop } = await standing(t)
  const both = [1, 2].map(() => spawn(process.execPath, [DAEMON, '--stay'], { env: w.env, stdio: 'ignore' }))
  t.after(() => both.map(c => c.kill('SIGKILL')))
  await Promise.race(both.map(c => once(c, 'exit')))
  const left = both.filter(c => c.exitCode === null)
  assert.equal(left.length, 1)
  const d = client(w.sock)
  await until('an answer', async () => (await d.get('/v1/data')).status === 200)
  const { records } = (await d.get('/v1/data')).body
  assert.equal(records.find(r => r.what === 'todos').n, readJson(w.env.TODO_FILE).items.length + 1)
  await stop(left[0])
})

test('while the saved data can’t be moved, Dominus works on its files and says so once', async t => {
  const { w, folder, stop } = await standing(t)
  mkdirSync(join(folder, 'dominus.db.importing', 'in-the-way'), { recursive: true })
  const first = await w.dominusd()
  const { body } = await first.get('/v1/data')
  assert.equal(body.isInDatabase, false)
  assert.match(body.why, /couldn’t be moved into the database/)
  const told = async d => (await d.get('/v1/snapshot')).body.notes.filter(n => /still saves to files/.test(n.title)).length
  assert.equal(await told(first), 1)
  assert.equal((await first.call('POST', '/v1/data/export', { folder: join(w.root, 'x') })).status, 409)
  assert.equal((await first.post('/v1/todos', { title: 'In a file', folder: w.root })).status, 201)
  assert.ok(readJson(w.env.TODO_FILE).items.some(i => i.title === 'In a file'))
  await stop(first.child)
  const second = await w.dominusd()
  assert.equal(await told(second), 1, 'told again at the next start')
  await stop(second.child)
  rmSync(join(folder, 'dominus.db.importing'), { recursive: true })
  const third = await w.dominusd()
  assert.equal((await third.get('/v1/data')).body.isInDatabase, true)
  assert.ok((await third.get('/v1/todos')).body.todos.some(x => x.title === 'In a file'))
})

test('a database from a newer version is left alone, and every answer says to update', async t => {
  const { w, database, stop, run } = await standing(t)
  const first = await w.dominusd()
  await stop(first.child)
  const db = new DatabaseSync(database)
  db.exec('PRAGMA journal_mode = DELETE; PRAGMA user_version = 99')
  db.close()
  const had = readFileSync(database)
  const child = spawn(process.execPath, [DAEMON, '--stay'], { env: w.env, stdio: 'ignore' })
  t.after(() => child.kill('SIGKILL'))
  const d = client(w.sock)
  await until('an answer', async () => (await d.get('/v1/health').catch(() => ({ status: 0 }))).status === 200)
  const r = await d.get('/v1/snapshot')
  assert.equal(r.status, 503)
  assert.match(r.body.detail, /saved by a newer version of Dominus\. Update Dominus/)
  const todo = await run(process.execPath, [join(CONF, 'bin', 'dominus-todo'), 'add', '--cat', 'bug', 'the build breaks'])
  assert.deepEqual([todo.status, todo.stdout], [1, ''])
  assert.match(todo.stderr, /newer version of Dominus/)
  child.kill('SIGKILL')
  await once(child, 'exit')
  assert.deepEqual(readFileSync(database), had)
})

test('a watcher from before the update hears what became of its approval, and what it removes is gone here', async t => {
  const { w, approval } = await standing(t)
  const old = join(w.root, 'old', 'services', 'watchers')
  mkdirSync(old, { recursive: true })
  writeFileSync(join(old, 'watch.ts'), 'setInterval(() => {}, 1000)\n')
  const watcher = spawn(process.execPath, [join(old, 'watch.ts'), 'https://github.com/jd/gizmo/pull/77', '--session', 's-mon'], { env: w.env, stdio: 'ignore' })
  t.after(() => watcher.kill('SIGKILL'))
  const d = await w.dominusd()
  await until('the older watcher to be found', () => existsSync(join(w.env.XDG_STATE_HOME, 'agent-hub', 'logs', 'data.log')) && /older watchers running/.test(readFileSync(join(w.env.XDG_STATE_HOME, 'agent-hub', 'logs', 'data.log'), 'utf8')))
  assert.equal((await d.call('POST', '/v1/proposals/1003-retry/reject')).body.isOk, true)
  await until('its file to say rejected', () => readJson(approval('1003-retry')).status === 'rejected')
  rmSync(approval('1003-retry'))
  await until('it to be gone', async () => (await w.saved('approvals/1003-retry.json')) === undefined)
  assert.deepEqual((await d.get('/v1/approval-history?q=1003-retry')).body.approvals.map(a => a.outcome), ['rejected'])
})

test('records that two versions changed are asked about, and the pick is kept', async t => {
  const { w, cli } = await standing(t)
  const d = asker(await w.dominusd())
  const { items } = readJson(w.env.TODO_FILE)
  assert.equal((await d.call('PATCH', `/v1/todos/${items[0].id}`, { title: 'Changed here' })).status, 200)
  writeFileSync(w.env.TODO_FILE, JSON.stringify({ v: 1, items: items.map((x, i) => (i ? x : { ...x, title: 'Changed by an older version' })) }))
  const title = async () => (await d.get('/v1/todos')).body.todos.find(x => x.id === items[0].id).title
  assert.match((await cli('data', 'check')).stdout, /Changed by two versions: todos/)
  assert.equal(await title(), 'Changed here')
  const [note, ...more] = (await d.get('/v1/snapshot')).body.notes.filter(n => /changed by two versions/.test(n.title))
  assert.match(note.message, /changed todos/)
  assert.deepEqual(more, [])
  assert.match((await cli('data', 'keep', 'files')).stdout, /Kept the files’ side of 1 record/)
  assert.equal(await title(), 'Changed by an older version')
  assert.match((await cli('data', 'keep', 'files')).stdout, /nothing to pick/)
  assert.deepEqual((await d.call('POST', '/v1/data/differences', { keep: 'database' })).body, { n: 0, kept: 0 })
  assert.equal((await d.call('POST', '/v1/data/differences', { keep: 'both' })).status, 422)
})

test('picking the files’ side of an approval that may have been sent says it stayed as it is', async t => {
  const { w, cli, database, stop } = await standing(t)
  await stop((await w.dominusd()).child)
  const db = openDatabase(database)
  const saved = { id: '1003-retry', kind: 'retry', status: 'failed', at: 1, title: 'Retry', result: { ok: false, message: '', isCutOff: true } }
  db.run("UPDATE records SET body = ? WHERE kind = 'approvals' AND id = '1003-retry.json'", JSON.stringify(saved))
  db.run("INSERT INTO differences (kind, id, at, body) VALUES ('approvals', '1003-retry.json', 1, ?)", JSON.stringify({ ...saved, status: 'pending' }))
  db.close()
  const d = await w.dominusd()
  const { stdout } = await cli('data', 'keep', 'files')
  assert.match(stdout, /^1 record stayed as the database has it, because it may already have been sent\.$/m)
  assert.doesNotMatch(stdout, /nothing to pick|Kept the files/)
  assert.equal((await d.get('/v1/proposals/1003-retry')).body.status, 'failed')
})

test('restoring a backup goes back to it, and what was there is backed up first', async t => {
  const { w, cli, folder, database, stop } = await standing(t)
  const first = await w.dominusd()
  assert.match((await cli('data', 'restore')).stderr, /there is no backup yet/)
  await stop(first.child)
  const db = openDatabase(database)
  await backUp(db, places(folder), { info: () => {} })
  db.close()
  const second = await w.dominusd()
  await second.post('/v1/todos', { title: 'After the backup', folder: w.root })
  const restored = await cli('data', 'restore')
  assert.equal(restored.status, 0, restored.stderr)
  assert.match(restored.stdout, /restored dominus-\d{8}-\d{9}\.db[\s\S]*what was there before is in /)
  await until('dominusd to have stopped', () => second.child.exitCode !== null)
  const third = await w.dominusd().catch(() => client(w.sock))
  assert.equal((await third.get('/v1/todos')).body.todos.some(x => x.title === 'After the backup'), false)
  assert.equal((await third.get('/v1/data')).body.backups.length, 2)
  if (third.child) await stop(third.child)
})

test('a restore whose dominusd doesn’t come back fails, though the data is restored', async t => {
  const { w, cli, folder, database, stop } = await standing(t)
  const first = await w.dominusd()
  await stop(first.child)
  const db = openDatabase(database)
  await backUp(db, places(folder), { info: () => {} })
  db.close()
  await w.dominusd()
  const root = join(w.root, 'install')
  mkdirSync(join(root, 'versions', '0.2.0', 'backend', 'bin'), { recursive: true })
  writeFileSync(join(root, 'versions', '0.2.0', 'backend', 'bin', 'dominusd'), '#!/bin/sh\nexit 1\n', { mode: 0o755 })
  symlinkSync(join('versions', '0.2.0'), join(root, 'current'))
  Object.assign(w.env, { DOMINUS_HOME: root })
  const restored = await cli('data', 'restore')
  assert.match(restored.stdout, /restored dominus-[\s\S]*dominusd: it didn’t start/)
  assert.equal(restored.status, 1)
})

test('going back to a version that keeps files writes them first, and updating again takes them in', async t => {
  const { w, database, folder, cli } = await standing(t)
  const root = join(w.root, 'install')
  const [older, newer] = ['0.1.0', '0.2.0'].map(v => join(root, 'versions', v))
  Object.assign(w.env, { DOMINUS_HOME: root })
  for (const dir of [older, newer]) mkdirSync(join(dir, 'backend', 'bin'), { recursive: true })
  rmSync(join(newer, 'backend'), { recursive: true })
  symlinkSync(join(REPO, 'backend'), join(newer, 'backend'))
  const seen = join(w.root, 'older-ran')
  const pidFile = join(w.env.XDG_RUNTIME_DIR, 'agent-hub', 'dominusd.pid')
  mkdirSync(join(older, 'backend', 'daemon'))
  writeFileSync(join(older, 'backend', 'daemon', 'dominusd.ts'), `import { copyFileSync, rmSync, writeFileSync } from 'node:fs'
import { createServer } from 'node:http'
copyFileSync(${JSON.stringify(w.env.TODO_FILE)}, ${JSON.stringify(seen)})
rmSync(${JSON.stringify(w.sock)}, { force: true })
writeFileSync(${JSON.stringify(pidFile)}, String(process.pid))
createServer((_, res) => res.end('{}')).listen(${JSON.stringify(w.sock)})
`)
  writeFileSync(join(older, 'backend', 'bin', 'dominusd'), `#!/bin/sh\nexec '${process.execPath}' "$(dirname "$0")/../daemon/dominusd.ts"\n`, { mode: 0o755 })
  t.after(() => {
    if (existsSync(pidFile)) process.kill(Number(readFileSync(pidFile, 'utf8')), 'SIGKILL')
  })
  symlinkSync(join('versions', '0.2.0'), join(root, 'current'))

  const d = await w.dominusd()
  const running = client(w.sock)
  await d.post('/v1/todos', { title: 'Since the update', folder: w.root })
  assert.equal((await d.call('DELETE', `/v1/proposals/${PUSH}`)).status, 204)
  const mine = async api => (await api.get('/v1/todos')).body.todos.some(x => x.title === 'Since the update')
  chmodSync(join(folder, 'approvals'), 0o500)
  const failed = await cli('rollback')
  chmodSync(join(folder, 'approvals'), 0o700)
  assert.equal(failed.status, 1, failed.stdout)
  assert.match(failed.stderr, /EACCES/)
  assert.deepEqual([readlinkSync(join(root, 'current')), existsSync(seen), existsSync(database)], [join('versions', '0.2.0'), false, true])
  const { isInDatabase, differences } = (await running.get('/v1/data')).body
  assert.deepEqual([await mine(running), isInDatabase, differences], [true, true, []], 'the command started it again')

  const back = await cli('rollback')
  assert.equal(back.status, 0, back.stderr + back.stdout)
  assert.match(back.stdout, /written back to them/)
  await until('the older version to run', () => existsSync(seen))
  assert.ok(readJson(seen).items.some(i => i.title === 'Since the update'), 'the older version started before its files were written')
  assert.equal(existsSync(join(folder, 'approvals', `${PUSH}.json`)), false, 'a dismissed approval would wait again')
  assert.equal(existsSync(database), false)
  assert.equal(readdirSync(folder).filter(n => n.startsWith('dominus.db.rolled-back-')).length, 1)

  const items = [...readJson(w.env.TODO_FILE).items, { id: 'zzz', title: 'By the older version', cat: 'bug', note: '', created: 1, done: null, root: '', repo: 'none' }]
  writeFileSync(w.env.TODO_FILE, JSON.stringify({ v: 1, items }))
  const again = await cli('use', '0.2.0')
  assert.equal(again.status, 0, again.stderr + again.stdout)
  const titles = (await running.get('/v1/todos')).body.todos.map(x => x.title)
  assert.ok(['Since the update', 'By the older version'].every(x => titles.includes(x)), titles.join(', '))
  assert.equal((await running.get('/v1/data')).body.isInDatabase, true)
})

test('a stop while something is saved loses nothing that was answered', async t => {
  const { w } = await standing(t)
  const first = await w.dominusd()
  const added = await Promise.all(Array.from({ length: 20 }, (_, i) => first.post('/v1/todos', { title: `Kept ${i}`, folder: w.root })))
  assert.ok(added.every(r => r.status === 201))
  first.child.kill('SIGKILL')
  await once(first.child, 'exit')
  const second = await w.dominusd()
  const titles = new Set((await second.get('/v1/todos')).body.todos.map(x => x.title))
  assert.deepEqual(added.map((_, i) => `Kept ${i}`).filter(x => !titles.has(x)), [])
})

test('checking the data fails and names what could not be looked at, and says when there is no database', { skip: process.getuid?.() === 0 && 'root reads everything' }, async t => {
  const { w, folder, cli, stop } = await standing(t)
  const first = await w.dominusd()
  chmodSync(join(folder, 'approvals'), 0)
  const said = await cli('data', 'check')
  chmodSync(join(folder, 'approvals'), 0o700)
  assert.equal(said.status, 1)
  assert.match(said.stdout, /^Not looked at: .*approvals\. The log says why\.$/m)
  assert.doesNotMatch(said.stdout, /The data is well/)
  assert.equal((await cli('data', 'check')).status, 0)
  await stop(first.child)

  const other = await standing(t)
  mkdirSync(join(other.folder, 'dominus.db.importing', 'in-the-way'), { recursive: true })
  await other.w.dominusd()
  const inFiles = await other.cli('data', 'check')
  assert.equal(inFiles.status, 1)
  assert.match(inFiles.stdout, /Your data is in files[\s\S]*There is no database to look over/)
})

for (const how of ['can be marked', 'can’t be marked'])
  test(`a push still being sent when Dominus stops, which ${how}, is sent once and its outcome kept`, async t => {
    const { w } = await standing(t)
    const [started, go, sent] = ['push-started', 'push-goes-on', 'pushes'].map(name => join(w.root, name))
    writeFileSync(join(w.origin, 'hooks', 'post-receive'), `#!/bin/sh\necho pushed >>'${sent}'\ntouch '${started}'\nwhile [ ! -f '${go}' ]; do sleep 0.05; done\n`, { mode: 0o755 })
    const first = await w.dominusd()
    const run = join(w.env.XDG_RUNTIME_DIR, 'agent-hub')
    const marker = join(run, 'dominusd.sending')
    if (how === 'can’t be marked') mkdirSync(marker)
    const answer = first.call('POST', `/v1/proposals/${PUSH}/approve?wait=true`, {}).catch(() => null)
    await until('the push to start', () => existsSync(started))
    const gone = once(first.child, 'exit')
    first.child.kill('SIGTERM')
    if (how === 'can be marked') await until('the mark that it is still sending', () => existsSync(marker) && readJson(marker).pid === first.child.pid)
    else await until('the log to say so', () => /sending not marked/.test(readFileSync(join(w.env.XDG_STATE_HOME, 'agent-hub', 'logs', 'dominusd.log'), 'utf8')))
    assert.equal(first.child.exitCode, null, 'it left while the push ran')
    writeFileSync(go, '')
    assert.equal((await gone)[0], 0)
    await answer
    if (how === 'can be marked') assert.equal(existsSync(marker), false)
    const second = await w.dominusd()
    const { approvals } = (await second.get('/v1/approval-history')).body
    assert.equal(approvals.find(x => x.id === PUSH)?.outcome, 'done')
    assert.equal(readFileSync(sent, 'utf8'), 'pushed\n')
  })

test('dominusd --once lists the agents as the database has them, with and without one running', async t => {
  const { w, run, stop } = await standing(t)
  const first = await w.dominusd()
  const listed = async () => {
    const r = await run(process.execPath, [DAEMON, '--once'])
    assert.equal(r.status, 0, r.stderr)
    return JSON.parse(r.stdout).map(a => a.id).sort()
  }
  const ids = (await first.get('/v1/agents')).body.agents.map(a => a.id).sort()
  assert.ok(ids.length)
  assert.deepEqual(await listed(), ids)
  assert.equal((await first.call('POST', '/v1/proposals/1003-retry/reject')).body.isOk, true)
  await stop(first.child)
  const waits = JSON.parse((await run(process.execPath, [DAEMON, '--once'])).stdout).flatMap(a => a.proposals ?? []).map(p => p.id)
  assert.equal(waits.includes('1003-retry'), false)
})
