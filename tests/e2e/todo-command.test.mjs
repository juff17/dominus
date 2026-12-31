import assert from 'node:assert/strict'
import { spawn, spawnSync } from 'node:child_process'
import { once } from 'node:events'
import { createServer } from 'node:http'
import { join } from 'node:path'
import { text } from 'node:stream/consumers'
import { after, before, test } from 'node:test'
import { CONF, listening } from '../harness.mjs'
import { asker } from './ask.mjs'
import { world } from './world.mjs'

let w
let api

before(async () => {
  w = await world()
  api = asker(await w.dominusd())
})
after(async () => {
  await w?.close()
})

const todo = (...args) => spawnSync(process.execPath, [join(CONF, 'bin', 'dominus-todo'), ...args], { cwd: join(w.root, 'projects', 'api'), env: w.env, encoding: 'utf8', timeout: 20_000 })

test('dominus-todo adds, changes, lists and removes through dominusd, which keeps every other todo', async () => {
  const had = (await api.get('/v1/todos')).body.todos.map(x => x.id)
  const added = todo('add', '--cat', 'bug', '--by', 'you', 'the', 'build', 'breaks')
  const id = /^Added (\w+): the build breaks \(bug, api\)$/m.exec(added.stdout)?.[1]
  assert.ok(id, `${added.stdout}${added.stderr}`)
  assert.match(todo('edit', id, '--note', 'since Tuesday').stdout, new RegExp(`^Edited ${id}`))
  const shown = (await api.get('/v1/todos')).body.todos
  assert.deepEqual(shown.map(x => x.id), [...had, id])
  assert.equal(shown.at(-1).note, 'since Tuesday')
  assert.match(todo('list').stdout, new RegExp(`${id}  \\[ \\] bug`))
  const doneAt = async () => (await api.get('/v1/todos')).body.todos.find(x => x.id === id).doneAt
  assert.match(todo('done', id).stdout, new RegExp(`^Done ${id}`))
  assert.ok((await doneAt()) > 0)
  assert.equal(todo('undo', id).status, 0)
  assert.equal(await doneAt(), null)
  assert.match(todo('rm', id).stdout, new RegExp(`^Removed ${id}`))
  assert.deepEqual((await api.get('/v1/todos')).body.todos.map(x => x.id), had)
})

test('a mistake says so and changes nothing', async () => {
  const r = todo('done', 'nobody')
  assert.deepEqual([r.status, r.stderr], [1, 'dominus-todo: no single todo matches "nobody"\n'])
  assert.equal((await api.call('POST', '/v1/todos/changes', { change: 'add', item: { title: 'x' } })).status, 422)
})

test('a filing is given up by the process that ran it, taken over once that is gone, and then filed', async () => {
  const change = async c => (await api.call('POST', '/v1/todos/changes', c)).body.item
  const item = await change({ change: 'add', item: { title: 'look into it', root: w.root, repo: 'none', filing: { started: 1, pid: process.pid } } })
  assert.equal((await change({ change: 'giveUp', id: item.id, pid: 1, error: 'not mine' })).filing.error, undefined)
  assert.equal((await change({ change: 'giveUp', id: item.id, pid: process.pid, error: 'too slow' })).filing.error, 'too slow')
  assert.equal((await change({ change: 'refile', id: item.id, filing: { started: 2, pid: process.pid } })).filing.started, 2)
  const filed = await change({ change: 'file', id: item.id, fields: { title: 'Look into the export' } })
  assert.deepEqual([filed.title, filed.filing], ['Look into the export', undefined])
  assert.equal(await change({ change: 'file', id: item.id, fields: { title: 'Again' } }), null)
})

test('a todo whose answer is lost may have been added, and the command says where to look', async t => {
  const sock = join(w.root, 'cut.sock')
  const server = createServer((req, res) => (req.url === '/v1/health' || req.url === '/v1/todos/saved' ? res.end('{}') : req.socket.destroy()))
  await listening(server, sock)
  t.after(() => server.close())
  const child = spawn(process.execPath, [join(CONF, 'bin', 'dominus-todo'), 'add', '--cat', 'bug', 'the build breaks'], { cwd: w.root, env: { ...w.env, DOMINUS_API_SOCKET: sock }, stdio: ['ignore', 'pipe', 'pipe'] })
  const [stdout, stderr, [status]] = await Promise.all([text(child.stdout), text(child.stderr), once(child, 'close')])
  assert.deepEqual([status, stdout], [1, ''])
  assert.match(stderr, /may already be saved.*dominus-todo list/)
})
