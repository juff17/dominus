import assert from 'node:assert/strict'
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { after, before, test } from 'node:test'
import { dir, file } from '../../backend/core/contract.ts'
import { places } from '../../backend/services/data/places.ts'
import { withLogs } from '../fixtures/logs/box.mjs'
import { PROJECT, REPO_NAME, STORE_WORKER, pullUrl } from '../fixtures/names.ts'
import { asker, until } from './ask.mjs'
import { unlisted, world } from './world.mjs'

const PUSH = '1001-push-gizmo'
const RETRY = '2001-retry-gizmo'
const RUN = `gh/${`repos/${PROJECT}/actions/runs/601`.replaceAll('/', '_')}.json`
const DUE_MS = 45_000

let w
let api
let watcher
let was

const approvalFile = id => join(file('approvals', w.env), `${id}.json`)
const statusOf = async id => (await api.get(`/v1/proposals/${id}`)).body.status
const agentOf = async id => (await api.snapshot()).agents.find(a => a.id === id)
const watcherNow = async () => (await api.get('/v1/watchers')).body.watchers.find(x => x.id === watcher.name)
const startsOf = id => w.calls('claude-calls').slice(was.calls).filter(c => ['--resume', 'respawn'].includes(c.args[0]) && c.args[1] === id)

before(async () => {
  w = await world()
  withLogs(w)
  w.box.settings({ ...JSON.parse(readFileSync(w.env.AGENT_HUB_SETTINGS, 'utf8')), 'hub.restartStopped': true })
  const push = JSON.parse(readFileSync(approvalFile(PUSH), 'utf8'))
  const pr = { url: pullUrl(77), host: 'github.com', project: PROJECT, number: 77, forge: 'github', repo: REPO_NAME, ref: '#77', key: `github.com/${PROJECT}#77` }
  writeFileSync(approvalFile(RETRY), JSON.stringify({ id: RETRY, kind: 'retry', status: 'pending', at: push.at, title: 'Retry build', key: 'retry:55', claude_session: 's-mon', session: 's-mon', pr, job: { id: '55', name: 'build', run_id: '601' } }))
  w.forgeSays(RUN, { id: 601, status: 'in_progress' })

  api = asker(await w.dominusd())
  const approved = (await api.post(`/v1/proposals/${RETRY}/approve?wait=true`)).body
  assert.equal(approved.isOk, true, approved.message)
  const started = (await api.post('/v1/watchers?wait=true', { prompt: 'Tell me if this rollout goes bad', place: STORE_WORKER })).body
  assert.equal(started.isOk, true, started.message)
  watcher = started
  await until('the log watcher to have its session', async () => (await watcherNow())?.agentId)
  await until('the running monitor to be saved', async () => 's-mon' in ((await w.saved('running.json'))?.sessions ?? {}))
  await until('the working agent to be saved', async () => 's-work' in ((await w.saved('in-work.json'))?.sessions ?? {}))
  was = {
    calls: w.calls('claude-calls').length,
    session: (await watcherNow()).agentId,
    push: await statusOf(PUSH),
    retry: await statusOf(RETRY),
    notes: (await api.snapshot()).notes.map(n => n.title),
    work: (await agentOf('s-work')).state,
  }
  assert.deepEqual([was.push, was.retry, was.work], ['pending', 'scheduled', 'working'])

  api = asker(await w.reboot())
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
  assert.deepEqual([more, startsOf('job-mon')], [[], []], 'started twice, or without being told to watch again')
  assert.match(call.args[2], /PR #77 pipeline/)
})

test('a log watcher is resumed in its own session, once, and still watches', async () => {
  await until('the log watcher to be resumed', () => startsOf(was.session).length)
  await until('the log watcher to be live', async () => (await agentOf(was.session))?.stopped !== true && (await agentOf(was.session)))
  const x = await watcherNow()
  assert.deepEqual([x.state, x.reads], ['running', [STORE_WORKER]])
  assert.equal(startsOf(was.session).length, 1)
})

test('an agent that was working is started again, once, and works on', async () => {
  await until('the agent to be restarted', () => startsOf('job-work').length)
  await until('it to work', async () => {
    const a = await agentOf('s-work')
    return a?.state === 'working' && !a.stopped
  })
  assert.equal(startsOf('job-work').length, 1)
})

test('a monitor you stopped stays off the list after a reboot, also when an older version saved that', async t => {
  const own = await world()
  t.after(() => own.close())
  const old = file('oldStopped', own.env)
  mkdirSync(old, { recursive: true })
  writeFileSync(join(old, 's-mon.t1'), '')
  const monitorsOf = async d => (await d.get('/v1/snapshot')).body.agents.find(a => a.id === 's-mon' && !a.stopped)?.monitors
  const first = await own.dominusd()
  assert.deepEqual(await monitorsOf(first), [])
  assert.equal(existsSync(old), false)
  const second = await own.reboot()
  const session = join(own.box.claude, 'sessions', 's-mon.json')
  writeFileSync(session, JSON.stringify({ ...JSON.parse(readFileSync(session, 'utf8')), pid: own.agentPid, startedAt: Date.now() }))
  await until('the session to be live', () => monitorsOf(second))
  assert.deepEqual(await monitorsOf(second), [])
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
  for (const name of ['login', 'dominusd.pid.start', 'mcp-sessions.json.0a.tmp', 'login2', 'queue.json']) writeFileSync(join(run, name), '')
  assert.deepEqual(unlisted(run).sort(), ['login2', 'queue.json'])
})
