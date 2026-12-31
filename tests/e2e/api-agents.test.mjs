import assert from 'node:assert/strict'
import { spawn, spawnSync } from 'node:child_process'
import { join } from 'node:path'
import { after, before, test } from 'node:test'
import { asker, until } from './ask.mjs'
import { world } from './world.mjs'

let w
let api
const procs = []
const groups = []

before(async () => {
  w = await world()
  api = asker(await w.dominusd())
})
after(async () => {
  for (const p of procs) p.kill('SIGKILL')
  for (const pid of groups) if (isUp(pid)) process.kill(-pid, 'SIGKILL')
  await w?.close()
})

const isUp = group => {
  try {
    return process.kill(-group, 0)
  } catch {
    return false
  }
}
const agentOf = async id => (await api.snapshot()).agents.find(a => a.id === id)
const slug = p => p.replace(/[^a-zA-Z0-9]/g, '-')

/** @param {string} id @param {number | undefined} pid @param {object[]} entries @param {string} status */
function openSession(id, pid, entries = [], status = 'idle') {
  const cwd = join(w.root, 'projects', 'api')
  const now = Date.now()
  w.box.write(join(w.box.claude, 'projects', slug(cwd), `${id}.jsonl`), [{ type: 'user', timestamp: new Date(now - 60_000).toISOString(), message: { role: 'user', content: `Work of ${id}` } }, ...entries].map(e => `${JSON.stringify(e)}\n`).join(''))
  w.box.write(join(w.box.claude, 'sessions', `${id}.json`), { sessionId: id, pid, cwd, kind: 'interactive', status, startedAt: now - 60_000, statusUpdatedAt: now - 30_000 })
}

test('answer: allow and deny each press their own key in the agent’s session, once', async () => {
  const folder = join(w.root, 'projects', 'api')
  for (const [decision, key] of [['allow', '1'], ['deny', '\x1b']]) {
    const command = `npm run ${decision}-me`
    const { jobId } = (await api.post('/v1/agents?wait=true', { folder, prompt: `Ask to run ${command}`, inWorktree: false })).body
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

test('restart the stopped ones you name: each is respawned', async () => {
  const r = (await api.post('/v1/agents/restart-stopped?wait=true', { agentIds: ['s-stopped'] })).body
  assert.equal(r.isOk, true, r.message)
  assert.deepEqual(w.calls('claude-calls').filter(c => c.args[0] === 'respawn').map(c => c.args[1]), ['job-stopped'])
})

test('close: the agent’s own job is stopped, and no other', async () => {
  const r = await api.post('/v1/agents/s-done/close', { how: 'job' })
  assert.equal(r.body.isOk, true, r.body.message)
  assert.deepEqual(w.calls('claude-calls').filter(c => c.args[0] === 'stop').map(c => c.args[1]), ['job-done'])
})

test('an agent in a terminal Dominus doesn’t hold can’t be shown, shelled into or closed, now or when its PRs merge', async () => {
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
  const pick = await api.call('PUT', '/v1/agents/s-outside/close-when-merged', { isOn: true })
  assert.deepEqual([pick.status, pick.body.type], [409, 'cannot-close'])
  assert.equal((await agentOf('s-outside')).closesWhenMerged, null)
  openSession('s-outside-busy', p.pid, [], 'busy')
  await until('it working', async () => (await agentOf('s-outside-busy'))?.state === 'working')
  assert.equal((await agentOf('s-outside-busy')).closesWhenMerged, null)
  assert.equal(p.exitCode ?? p.signalCode, null)
})

async function watching(id, task, command) {
  const holder = spawn('sh', ['-c', `setsid sh -c '${command}' & wait`], { stdio: 'ignore' })
  procs.push(holder)
  const monitor = await until('the monitor’s own process group', () => {
    const pid = Number(spawnSync('pgrep', ['-P', String(holder.pid)], { encoding: 'utf8' }).stdout)
    return pid && isUp(pid) && pid
  })
  groups.push(monitor)
  const at = new Date().toISOString()
  openSession(id, holder.pid, [
    { type: 'assistant', timestamp: at, message: { role: 'assistant', content: [{ type: 'tool_use', id: 'h1', name: 'Monitor', input: { command, description: 'the build' } }] } },
    { type: 'user', timestamp: at, message: { role: 'user', content: [{ type: 'tool_result', tool_use_id: 'h1', content: `Monitor started (task ${task}, expires in 8h)` }] } },
    { type: 'assistant', timestamp: at, message: { role: 'assistant', content: [{ type: 'text', text: 'Watching.' }], stop_reason: 'end_turn' } },
  ])
  await until('the monitor', async () => (await api.get('/v1/monitors')).body.monitors.find(m => m.key === `${id}:${task}`))
  return monitor
}

test('stop a monitor: all it runs ends, and another agent’s with the same command goes on', async () => {
  const command = 'sleep 86404; true'
  const [mine, other] = [await watching('s-holder', 't9', command), await watching('s-other', 't8', command)]
  const r = await api.post(`/v1/monitors/${encodeURIComponent('s-holder:t9')}/stop`)
  assert.equal(r.body.isOk, true, r.body.message)
  await until('everything the monitor ran to end', () => !isUp(mine))
  assert.ok(isUp(other), 'another agent’s monitor was stopped too')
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
