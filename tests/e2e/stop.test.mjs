import assert from 'node:assert/strict'
import { spawn } from 'node:child_process'
import { once } from 'node:events'
import { chmodSync, existsSync, mkdirSync, readFileSync, readdirSync, rmSync, symlinkSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { text } from 'node:stream/consumers'
import { after, before, test } from 'node:test'
import { CONF } from '../harness.mjs'
import { asAgentOf, asker, until } from './ask.mjs'
import { client, world } from './world.mjs'

const PUSH = '1001-push-gizmo'
const DAEMON = join(CONF, 'daemon', 'dominusd.ts')
const START = join(CONF, 'core', 'start.ts')
const STARTS_OR_RUNS = /\/daemon\/dominusd\.ts\0|\/bin\/dominusd\0/

/** @type {Awaited<ReturnType<typeof world>>} */
let w

before(async () => {
  w = await world()
})
after(async () => {
  await w?.close()
})

test('a stop closes the API at once, also while a job is stuck, or the dominusd started next would find it answering and quit', async () => {
  const d = await w.dominusd()
  const tmux = join(w.root, 'bin', 'tmux')
  const asked = join(w.root, 'tmux-asked')
  const jobsLog = join(w.env.XDG_STATE_HOME, 'agent-hub', 'logs', 'jobs.log')
  const saysStuck = () => existsSync(jobsLog) && /jobs still running .*"read agents"/.test(readFileSync(jobsLog, 'utf8'))
  const exited = new Promise(resolve => d.child.once('exit', resolve))
  try {
    writeFileSync(tmux, `#!/bin/sh\ntrap '' TERM\n: >"${asked}"\nexec sleep 60\n`)
    chmodSync(tmux, 0o755)
    await until('reading the agents to hang', () => existsSync(asked))
    d.child.kill('SIGTERM')
    const answers = () => d.get('/v1/health').then(() => true, () => false)
    await until('the API to close', async () => !(await answers()))
    assert.equal(saysStuck(), false, 'the API answered until dominusd gave up on the stuck job')
  } finally {
    rmSync(tmux, { force: true })
  }
  await exited
  assert.equal(saysStuck(), true, 'no job was stuck, so this proved nothing')
})

/** @param {import('node:test').TestContext} t */
async function fresh(t) {
  const own = await world()
  const run = join(own.env.XDG_RUNTIME_DIR, 'agent-hub')
  const running = () =>
    readdirSync('/proc').filter(pid => {
      if (!/^\d+$/.test(pid)) return false
      try {
        return STARTS_OR_RUNS.test(readFileSync(`/proc/${pid}/cmdline`, 'utf8')) && readFileSync(`/proc/${pid}/environ`, 'utf8').includes(`XDG_RUNTIME_DIR=${own.env.XDG_RUNTIME_DIR}\0`)
      } catch {
        return false
      }
    }).map(Number)
  t.after(async () => {
    for (const pid of running()) process.kill(pid, 'SIGKILL')
    await own.close()
  })
  return { w: own, run, running, log: () => readFileSync(join(own.env.XDG_STATE_HOME, 'agent-hub', 'logs', 'dominusd.log'), 'utf8') }
}

test('asked to stop during a push, it takes nothing new, still answers reads, and ends once the push is out', async t => {
  const { w: own, run } = await fresh(t)
  const [started, go, sent] = ['push-started', 'push-goes-on', 'pushes'].map(name => join(own.root, name))
  writeFileSync(join(own.origin, 'hooks', 'post-receive'), `#!/bin/sh\necho pushed >>'${sent}'\ntouch '${started}'\nwhile [ ! -f '${go}' ]; do sleep 0.05; done\n`, { mode: 0o755 })
  const first = await own.dominusd()
  const { call } = asker(first)
  const approved = first.call('POST', `/v1/proposals/${PUSH}/approve?wait=true`, {})
  await until('the push to start', () => existsSync(started))
  const gone = once(first.child, 'exit')
  assert.deepEqual((await call('POST', '/v1/stop', { by: 'command' })).body, { pid: first.child.pid })
  assert.equal((await call('POST', '/v1/stop', { by: 'app' })).status, 202, 'a second one that asks hears the same')
  const refused = await first.call('POST', '/v1/todos', { title: 'Too late', folder: own.root })
  assert.deepEqual([refused.status, refused.body.type], [503, 'finishing'])
  assert.match(refused.body.title, /Dominus is restarting/)
  assert.equal((await call('POST', '/v1/mcp/sessions', {}, asAgentOf(own))).status, 201, 'a session that starts now would have no tools')
  assert.equal((await call('GET', '/v1/todos')).body.todos.some(x => x.title === 'Too late'), false)
  assert.equal(first.child.exitCode, null)
  writeFileSync(go, '')
  assert.deepEqual([(await approved).status, (await approved).body.isOk], [200, true])
  assert.deepEqual(await gone, [0, null])
  assert.deepEqual([existsSync(own.sock), existsSync(join(run, 'dominusd.pid'))], [false, false])
  const second = await own.dominusd()
  assert.equal((await second.get('/v1/approval-history')).body.approvals.find(x => x.id === PUSH)?.outcome, 'done')
  assert.equal(readFileSync(sent, 'utf8'), 'pushed\n')
})

test('while an approval is sent it is marked, and the mark goes when it is done though dominusd runs on', async t => {
  const { w: own, run } = await fresh(t)
  const [started, go] = ['push-started', 'push-goes-on'].map(name => join(own.root, name))
  writeFileSync(join(own.origin, 'hooks', 'post-receive'), `#!/bin/sh\ntouch '${started}'\nwhile [ ! -f '${go}' ]; do sleep 0.05; done\n`, { mode: 0o755 })
  const d = await own.dominusd()
  const mark = join(run, 'dominusd.sending')
  const approved = d.call('POST', `/v1/proposals/${PUSH}/approve?wait=true`, {})
  await until('the push to start', () => existsSync(started))
  assert.equal(JSON.parse(readFileSync(mark, 'utf8')).pid, d.child.pid)
  writeFileSync(go, '')
  assert.equal((await approved).body.isOk, true)
  await until('the mark to go', () => !existsSync(mark), 3000)
  assert.equal((await d.get('/v1/health')).body.pid, d.child.pid)
})

test('a request to stop that doesn’t say who asks, or says more, stops nothing', async t => {
  const { w: own } = await fresh(t)
  const d = await own.dominusd()
  const { call } = asker(d)
  assert.deepEqual(await Promise.all([{}, { by: 'someone' }, { by: 'app', now: true }].map(async body => (await call('POST', '/v1/stop', body)).status)), [422, 422, 422])
  assert.equal((await d.post('/v1/todos', { title: 'Still here', folder: own.root })).status, 201)
})

test('one whose socket and pid file were removed leaves, so the next start answers', async t => {
  const { w: own, run, running } = await fresh(t)
  const first = await own.dominusd()
  for (const name of ['api.sock', 'dominusd.pid', 'api.token', 'mcp.token']) rmSync(join(run, name))
  await until('the one nobody can reach to leave', () => first.child.exitCode !== null)
  const second = await own.dominusd()
  assert.equal((await second.get('/v1/health')).body.pid, second.child.pid)
  assert.deepEqual(running(), [second.child.pid])
})

test('the app, an agent and the command start it at the same moment, and one runs', async t => {
  const { w: own, running } = await fresh(t)
  const starters = ['app', 'agent', 'hook', 'command', 'app', 'command'].map(by => spawn(process.execPath, ['--input-type=module', '-e', 'const c = await import(process.argv[1]); process.exit((await c.ensureApi(process.argv[2], { waitMs: 20000 })) ? 0 : 3)', START, by], { env: own.env, stdio: 'ignore' }))
  const codes = await Promise.all(starters.map(async c => (await once(c, 'exit'))[0]))
  assert.deepEqual(codes, codes.map(() => 0))
  await until('the others to leave', () => running().length === 1)
  const { body } = await client(own.sock).get('/v1/health')
  assert.deepEqual(running(), [body.pid])
  const starts = readFileSync(join(own.env.XDG_STATE_HOME, 'agent-hub', 'logs', 'client.log'), 'utf8')
  for (const by of ['app', 'agent', 'hook', 'command']) assert.match(starts, new RegExp(`dominusd starting .*"by":"${by}"`))
})

test('two restarts at the same moment end with one dominusd that answers', async t => {
  const { w: own, running } = await fresh(t)
  const root = join(own.root, 'install')
  mkdirSync(join(root, 'versions'), { recursive: true })
  symlinkSync(join(CONF, '..'), join(root, 'versions', 'dev'))
  symlinkSync(join('versions', 'dev'), join(root, 'current'))
  Object.assign(own.env, { DOMINUS_HOME: root })
  const first = await own.dominusd()
  const restart = async () => {
    const child = spawn(join(CONF, 'bin', 'dominus'), ['restart', '--daemon'], { env: own.env, stdio: ['ignore', 'pipe', 'inherit'] })
    const [out, [code]] = await Promise.all([text(child.stdout), once(child, 'close')])
    return { code, out }
  }
  const both = await Promise.all([restart(), restart()])
  const restarted = '  dominusd: stopped\n  dominusd: started\n'
  const cameBetween = '  dominusd: not running\n'
  const said = both.map(x => x.out)
  assert.deepEqual(both.map(x => x.code), [0, 0], said.join())
  assert.ok(said.includes(restarted), said.join())
  assert.deepEqual(said.filter(out => out !== restarted && out !== cameBetween), [], 'one that comes while the other has it stopped leaves the start to that one')
  await until('one to be left', () => running().length === 1)
  const { body } = await client(own.sock).get('/v1/health')
  assert.deepEqual(running(), [body.pid])
  assert.notEqual(body.pid, first.child.pid)
})

test('a dominusd that isn’t the version in use never opens the data: it starts the one that is, and leaves', async t => {
  const { w: own, running, log } = await fresh(t)
  const root = join(own.root, 'install')
  const bin = join(root, 'versions', '0.5.0', 'backend', 'bin')
  const ran = join(own.root, 'in-use-ran')
  mkdirSync(bin, { recursive: true })
  writeFileSync(join(bin, 'dominusd'), `#!/bin/sh\ntouch '${ran}'\n`, { mode: 0o755 })
  symlinkSync(join('versions', '0.5.0'), join(root, 'current'))
  const env = { ...own.env, DOMINUS_HOME: root }
  const left = spawn(process.execPath, [DAEMON], { env, stdio: 'ignore' })
  assert.deepEqual(await once(left, 'exit'), [0, null])
  await until('the one in use to run', () => existsSync(ran))
  assert.match(log(), /not the version in use/)
  const listed = spawn(process.execPath, [DAEMON, '--once'], { env, stdio: 'ignore' })
  assert.notEqual((await once(listed, 'exit'))[0], 0)
  assert.equal(existsSync(join(own.env.XDG_STATE_HOME, 'dominus', 'dominus.db')), false)
  assert.deepEqual(running(), [])
})

for (const how of ['marks that it is sending', 'is from before the database, and only its approval says so'])
  test(`one that ends but still sends, which ${how}, is waited for: the next opens no data beside it, and says why`, async t => {
    const { w: own, run, running } = await fresh(t)
    const old = join(own.root, 'old', 'daemon')
    mkdirSync(old, { recursive: true })
    writeFileSync(join(old, 'dominusd.ts'), 'setInterval(() => {}, 1000)\n')
    const before = spawn(process.execPath, [join(old, 'dominusd.ts')], { env: own.env, stdio: 'ignore' })
    await once(before, 'spawn')
    if (how.startsWith('marks')) {
      mkdirSync(run, { recursive: true })
      writeFileSync(join(run, 'dominusd.sending'), JSON.stringify({ pid: before.pid }))
    } else {
      const approval = join(own.env.XDG_STATE_HOME, 'dominus', 'approvals', `${PUSH}.json`)
      writeFileSync(approval, JSON.stringify({ ...JSON.parse(readFileSync(approval, 'utf8')), running: { pid: before.pid, at: Date.now(), by: 'user' } }))
    }
    const next = spawn(process.execPath, [DAEMON, '--stay'], { env: own.env, stdio: 'ignore' })
    const d = client(own.sock)
    const said = await until('the next one to answer', () => d.get('/v1/snapshot').catch(() => null))
    assert.equal(said.status, 503)
    assert.match(said.body.detail, /ran before is still finishing something/)
    assert.equal(existsSync(join(own.env.XDG_STATE_HOME, 'dominus', 'dominus.db')), false)
    before.kill('SIGKILL')
    await until('the next one to serve', async () => (await d.get('/v1/data').catch(() => ({ status: 0 }))).status === 200)
    assert.deepEqual(running(), [next.pid])
  })
