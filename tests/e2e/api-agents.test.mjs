import assert from 'node:assert/strict'
import { spawn } from 'node:child_process'
import { join } from 'node:path'
import { after, before, test } from 'node:test'
import { asker, until } from './ask.mjs'
import { world } from './world.mjs'

let w
let api
const procs = []

before(async () => {
  w = await world()
  api = asker(await w.dominusd())
})
after(async () => {
  for (const p of procs) p.kill('SIGKILL')
  await w?.close()
})

const agentOf = async id => (await api.snapshot()).agents.find(a => a.id === id)
const slug = p => p.replace(/[^a-zA-Z0-9]/g, '-')

/** @param {string} id @param {number | undefined} pid @param {object[]} entries */
function openSession(id, pid, entries = []) {
  const cwd = join(w.root, 'projects', 'api')
  const now = Date.now()
  w.box.write(join(w.box.claude, 'projects', slug(cwd), `${id}.jsonl`), [{ type: 'user', timestamp: new Date(now - 60_000).toISOString(), message: { role: 'user', content: `Work of ${id}` } }, ...entries].map(e => `${JSON.stringify(e)}\n`).join(''))
  w.box.write(join(w.box.claude, 'sessions', `${id}.json`), { sessionId: id, pid, cwd, kind: 'interactive', status: 'idle', startedAt: now - 60_000, statusUpdatedAt: now - 30_000 })
}

test('answer: allow and deny each press their own key in the agent’s session, once', async () => {
  const folder = join(w.root, 'projects', 'api')
  for (const [decision, key] of [['allow', '1'], ['deny', '\x1b']]) {
    const command = `npm run ${decision}-me`
    const { jobId } = (await api.post('/v1/agents?wait=true', { folder, prompt: `Ask to run ${command}`, inWorktree: false, isSandboxed: false })).body
    const a = await until('the permission prompt', async () => (await api.snapshot()).agents.find(x => x.jobId === jobId && x.need === 'permission'))
    const keys = () => w.calls('keys').filter(([id]) => id === a.id).map(([, k]) => k)
    assert.match(a.cmd, new RegExp(command))
    assert.equal((await api.post(`/v1/agents/${a.id}/answer`, { decision, since: a.since - 1 })).status, 409)
    assert.deepEqual(keys(), [], 'an answer to an older prompt pressed a key')
    const r = await until('the prompt on screen', async () => {
      const { body } = await api.post(`/v1/agents/${a.id}/answer`, { decision, cmd: a.cmd, since: a.since })
      return body.message.includes(command) && body
    })
    assert.equal(r.isOk, true, r.message)
    await until('the key', () => keys().length)
    assert.deepEqual(keys(), [key])
  }
})

test('close: the agent’s own job is stopped, and no other', async () => {
  const r = await api.post('/v1/agents/s-done/close', { how: 'job' })
  assert.equal(r.body.isOk, true, r.body.message)
  assert.deepEqual(w.calls('claude-calls').filter(c => c.args[0] === 'stop').map(c => c.args[1]), ['job-done'])
})

test('an agent in a terminal Dominus doesn’t hold can’t be shown, shelled into or closed', async () => {
  const p = spawn('sleep', ['86403'], { stdio: 'ignore' })
  procs.push(p)
  openSession('s-outside', p.pid)
  await until('it on the board', () => agentOf('s-outside'))
  for (const what of ['terminal', 'shell']) {
    const r = await api.get(`/v1/agents/s-outside/${what}`)
    assert.deepEqual([r.status, r.body.type], [409, 'no-terminal'], what)
  }
  const close = await api.post('/v1/agents/s-outside/close')
  assert.deepEqual([close.status, close.body.type], [409, 'cannot-close'])
  assert.equal(p.exitCode ?? p.signalCode, null)
})

test('stop a monitor: its process ends, and only its own', async () => {
  const command = 'sleep 86404; true'
  const holder = spawn('sh', ['-c', `sh -c '${command}' & wait`], { stdio: 'ignore', detached: true })
  procs.push(holder)
  const at = new Date().toISOString()
  openSession('s-holder', holder.pid, [
    { type: 'assistant', timestamp: at, message: { role: 'assistant', content: [{ type: 'tool_use', id: 'h1', name: 'Monitor', input: { command, description: 'the build' } }] } },
    { type: 'user', timestamp: at, message: { role: 'user', content: [{ type: 'tool_result', tool_use_id: 'h1', content: 'Monitor started (task t9, expires in 8h)' }] } },
    { type: 'assistant', timestamp: at, message: { role: 'assistant', content: [{ type: 'text', text: 'Watching.' }], stop_reason: 'end_turn' } },
  ])
  const gone = new Promise(r => holder.once('exit', r))
  await until('the monitor', async () => (await api.get('/v1/monitors')).body.monitors.find(m => m.key === 's-holder:t9'))
  const r = await api.post(`/v1/monitors/${encodeURIComponent('s-holder:t9')}/stop`)
  assert.equal(r.body.isOk, true, r.body.message)
  await gone
  assert.notEqual((await api.get('/v1/monitors')).body.monitors.find(m => m.key === 's-mon:t1').state, 'ended', 'another agent’s monitor was stopped too')
})

test('history: an agent still on the board isn’t in it, and can’t be read, removed or reopened there', async () => {
  for (const [method, path, body] of [['GET', 'transcript'], ['GET', 'links'], ['POST', 'reopen', {}], ['DELETE', '']]) {
    const r = await api.call(method, `/v1/history/s-work${path && `/${path}`}`, body)
    assert.deepEqual([r.status, r.body.type], [409, 'on-board'], `${method} ${path}`)
  }
  assert.ok(await agentOf('s-work'))
  assert.equal((await api.get('/v1/history/s-past/transcript?limit=x')).status, 422)
  assert.equal((await api.post('/v1/history/s-past/reopen', { where: 'moon' })).status, 422)
  assert.ok(!w.calls('claude-calls').some(c => c.args.includes('--resume')))
})
