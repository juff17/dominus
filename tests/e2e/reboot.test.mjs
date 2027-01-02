import assert from 'node:assert/strict'
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { after, before, test } from 'node:test'
import { dir, file } from '../../backend/core/contract.ts'
import { places } from '../../backend/services/data/places.ts'
import { PODS, withLogs } from '../fixtures/logs/box.mjs'
import { PROJECT, REPO_NAME, STORE, STORE_API, STORE_WORKER, pullUrl } from '../fixtures/names.ts'
import { spawnSync } from 'node:child_process'
import { once } from 'node:events'
import { waitFor } from '../../backend/bin/lib/logs-wait.ts'
import { CARRY_ON } from '../../backend/core/prompts/carry-on.ts'
import { CONF } from '../harness.mjs'
import { asAgent } from '../fixtures/logs/agent.mjs'
import { asker, until } from './ask.mjs'
import { unlisted, world } from './world.mjs'

const PUSH = '1001-push-gizmo'
const RETRY = '2001-retry-gizmo'
const RUN = `gh/${`repos/${PROJECT}/actions/runs/601`.replaceAll('/', '_')}.json`
const DUE_MS = 45_000
const CARRY_ON_MS = 45_000

let w
let api
let d
let box
let watcher
let was

const approvalFile = id => join(file('approvals', w.env), `${id}.json`)
const statusOf = async id => (await api.get(`/v1/proposals/${id}`)).body.status
const agentOf = async id => (await api.snapshot()).agents.find(a => a.id === id)
const watcherNow = async () => (await api.get('/v1/watchers')).body.watchers.find(x => x.id === watcher.name)
const toldToCarryOn = id => w.calls('claude-calls').slice(was.calls).filter(c => c.args.includes(CARRY_ON) && c.args.includes(id))
const startsOf = id => w.calls('claude-calls').slice(was.calls).filter(c => ['--resume', 'respawn'].includes(c.args[0]) && c.args[1] === id)

before(async () => {
  w = await world()
  box = withLogs(w)
  w.box.settings({ ...JSON.parse(readFileSync(w.env.AGENT_HUB_SETTINGS, 'utf8')), 'hub.restartStopped': true })
  const push = JSON.parse(readFileSync(approvalFile(PUSH), 'utf8'))
  const pr = { url: pullUrl(77), host: 'github.com', project: PROJECT, number: 77, forge: 'github', repo: REPO_NAME, ref: '#77', key: `github.com/${PROJECT}#77` }
  writeFileSync(approvalFile(RETRY), JSON.stringify({ id: RETRY, kind: 'retry', status: 'pending', at: push.at, title: 'Retry build', key: 'retry:55', claude_session: 's-mon', session: 's-mon', pr, job: { id: '55', name: 'build', run_id: '601' } }))
  w.forgeSays(RUN, { id: 601, status: 'in_progress' })
  writeFileSync(join(w.root, 'respawns-at-rest'), '')

  d = await w.dominusd()
  api = asker(d)
  const approved = (await api.post(`/v1/proposals/${RETRY}/approve?wait=true`)).body
  assert.equal(approved.isOk, true, approved.message)
  const started = (await api.post('/v1/watchers?wait=true', { prompt: 'Tell me if this rollout goes bad', place: STORE_WORKER })).body
  assert.equal(started.isOk, true, started.message)
  watcher = started
  await until('the log watcher to have its session', async () => (await watcherNow())?.agentId)
  const agent = await asAgent(w, d, watcher.jobId)
  const changed = await api.call('PATCH', '/v1/watchers/me', { reads: [STORE_WORKER, STORE_API], wakeOn: [{ on: 'lines', query: 'status>=500' }] }, agent.headers)
  assert.equal(changed.status, 200, JSON.stringify(changed.body))
  await until('the running monitor to be saved', async () => 's-mon' in ((await w.saved('running.json'))?.sessions ?? {}))
  await until('the working agent to be saved', async () => 's-work' in ((await w.saved('in-work.json'))?.sessions ?? {}))
  await until('the agent that was stopped before the first start to be started', () => w.calls('claude-calls').some(c => c.args[0] === 'respawn' && c.args[1] === 'job-stopped'))
  was = {
    calls: w.calls('claude-calls').length,
    session: (await watcherNow()).agentId,
    push: await statusOf(PUSH),
    retry: await statusOf(RETRY),
    notes: (await api.snapshot()).notes.map(n => n.title),
    work: (await agentOf('s-work')).state,
  }
  assert.deepEqual([was.push, was.retry, was.work], ['pending', 'scheduled', 'working'])

  agent.proc.kill('SIGKILL')
  await once(agent.proc, 'exit')
  d = await w.reboot()
  api = asker(d)
})
after(async () => {
  await w?.close()
})

test('an approval that waited still waits after a reboot, and can be approved', async () => {
  assert.equal(await statusOf(PUSH), 'pending')
  assert.ok((await api.snapshot()).proposals.some(p => p.id === PUSH), 'it is no longer in Approvals')
  const r = (await api.post(`/v1/proposals/${PUSH}/approve?wait=true`)).body
  assert.equal(r.isOk, true, r.message)
})

test('one that was approved but had not run keeps its yes, and runs when it is due', async () => {
  const reruns = () => w.calls('forge-calls').filter(c => c.some(a => /jobs\/55\/rerun/.test(a)))
  assert.deepEqual([await statusOf(RETRY), reruns()], ['scheduled', []])
  w.forgeSays(RUN, { id: 601, status: 'completed' })
  await until('it to run', async () => (await statusOf(RETRY)) === 'done', DUE_MS)
  assert.equal(reruns().length, 1)
})

test('a note is still there', async () => {
  assert.ok(was.notes.includes('Pipeline passed'))
  assert.ok((await api.snapshot()).notes.some(n => n.title === 'Pipeline passed'))
})

test('a monitor that ran is resumed in its own session, once', async () => {
  await until('the monitor to be resumed', () => startsOf('s-mon').length)
  await until('the resume to be saved as done', async () => (await w.saved('running.json')).sessions['s-mon'].isWaiting === undefined)
  const [call, ...more] = startsOf('s-mon')
  assert.deepEqual(more, [])
  assert.match(call.args[2], /PR #77 pipeline/)
})

test('a log watcher is resumed in its own session, and wakes on what it watched for', async t => {
  await until('the log watcher to be resumed', () => startsOf(was.session).length)
  const x = await until('the log watcher to be live', async () => {
    const now = await watcherNow()
    return (await agentOf(was.session))?.stopped ? null : now
  })
  assert.deepEqual([x.state, x.reads], ['running', [STORE_WORKER, STORE_API]])
  const { jobId } = await agentOf(was.session)
  const agent = await asAgent(w, d, jobId)
  t.after(() => agent.proc.kill('SIGKILL'))
  let said = ''
  const woken = waitFor(watcher.name, text => (said += text), { socketPath: w.sock, headers: () => agent.headers })
  box.podLog(STORE, PODS.k2x, 'worker', Date.now(), 'heartbeat ok after the reboot')
  box.podLog(STORE, 'petstore-api-5f6d7-aaaaa', 'api', Date.now(), 'POST /v1/render status=503 tenant=9001')
  await woken
  assert.match(said, /status=503 tenant=9001/)
  assert.doesNotMatch(said, /heartbeat ok after the reboot/)
})

test('an agent that was working is started again and told to carry on', async () => {
  await until('the agent to be restarted', () => startsOf('job-work').length)
  await until('it to be told to carry on', () => toldToCarryOn('s-work').length, CARRY_ON_MS)
})

test('each was started once, and one that was restarted in the last login is again', async () => {
  await until('the scheduled approval to have run', async () => (await statusOf(RETRY)) === 'done', DUE_MS)
  const starts = Object.fromEntries(['s-mon', 'job-mon', was.session, 'job-work', 'job-stopped'].map(id => [id, startsOf(id).length]))
  assert.deepEqual(starts, { 's-mon': 1, 'job-mon': 0, [was.session]: 1, 'job-work': 1, 'job-stopped': 1 })
  assert.equal(toldToCarryOn('s-work').length, 1)
})

test('a monitor you stopped stays off the list after a reboot, also when an older version saved that', async t => {
  const own = await world()
  t.after(() => own.close())
  const old = file('oldStopped', own.env)
  mkdirSync(old, { recursive: true })
  writeFileSync(join(old, 's-mon.t1'), '')
  const requests = file('oldStopRequests', own.env)
  mkdirSync(requests)
  writeFileSync(join(requests, 's-mon.t1'), `dominus-watch-pr ${pullUrl(77)}`)
  const monitorsOf = async d => (await d.get('/v1/snapshot')).body.agents.find(a => a.id === 's-mon' && !a.stopped)?.monitors
  const first = await own.dominusd()
  assert.deepEqual(await monitorsOf(first), [])
  assert.equal(existsSync(old), false)
  const second = await own.reboot()
  const session = join(own.box.claude, 'sessions', 's-mon.json')
  writeFileSync(session, JSON.stringify({ ...JSON.parse(readFileSync(session, 'utf8')), pid: own.agentPid, startedAt: Date.now() }))
  await until('the session to be live', () => monitorsOf(second))
  assert.deepEqual(await monitorsOf(second), [])
  const again = spawnSync(join(CONF, 'bin', 'dominus-watch-pr'), [pullUrl(77)], { env: { ...own.env, CLAUDE_CODE_SESSION_ID: 's-mon' }, encoding: 'utf8', timeout: 20_000 })
  assert.match(again.stdout, /stopped by the user from Monitors; do not re-arm/, 'its agent can start it again')
})

test('approvals and notes kept in files, as when the database can’t be made, survive a reboot too', async t => {
  const own = await world()
  t.after(() => own.close())
  const blockDatabase = () => mkdirSync(join(places(dir('closedState', own.env)).importing, 'in-the-way'), { recursive: true })
  const kept = async d => {
    assert.equal((await d.get('/v1/data')).body.isInDatabase, false)
    const { proposals, notes } = (await d.get('/v1/snapshot')).body
    return [proposals.some(p => p.id === PUSH), notes.some(n => n.title === 'Pipeline passed')]
  }
  blockDatabase()
  assert.deepEqual(await kept(await own.dominusd()), [true, true])
  const after = await own.reboot({ whileOff: blockDatabase })
  assert.deepEqual(await kept(after), [true, true], 'a reboot lost what waits for the user')
})

test('a file in the runtime folder with no entry is found, and one named after an entry is not', () => {
  const run = join(w.root, 'some-runtime')
  mkdirSync(join(run, 'stopped'), { recursive: true })
  for (const name of ['login', 'dominusd.pid.start', 'mcp-sessions.json.0a.tmp', 'login2', 'login.json', 'queue.json']) writeFileSync(join(run, name), '')
  assert.deepEqual(unlisted(run).sort(), ['login.json', 'login2', 'queue.json'])
})
