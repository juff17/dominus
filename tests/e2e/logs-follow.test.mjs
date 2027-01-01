import assert from 'node:assert/strict'
import { afterEach, beforeEach, test } from 'node:test'
import { setTimeout as sleep } from 'node:timers/promises'
import { parseQuery } from '../../backend/core/logline.ts'
import { logger } from '../../backend/core/log.ts'
import { run } from '../../backend/core/proc.ts'
import { logHub } from '../../backend/services/logs/hub.ts'
import { forgetContexts } from '../../backend/services/logs/kube.ts'
import { parsePlace } from '../../backend/core/log-place.ts'
import { TIMING } from '../../backend/services/logs/world.ts'
import { startStream } from '../../backend/services/logs/watch/logs-stream.ts'
import { MIN, composeStack, fakeLogs, petstore } from '../fixtures/logs/box.mjs'
import { PROD, STAGE, STORE } from '../fixtures/names.ts'

const path = process.env.PATH
const WORKER = `${STORE}/upload-worker`
const POD = 'web-7b9d4c5f6-aaaaa'
let box
let hub
/** @type {string[]} */
let only = []
let kubeconfig = ''
let shift = 0
let timing = { ...TIMING }
/** @type {string[]} */
let said = []
let starts = 0
const log = { ...logger('logs'), info: message => void said.push(message) }

async function until(what, fn, ms = 30_000) {
  const end = Date.now() + ms
  for (;;) {
    const v = await fn()
    if (v) return v
    if (Date.now() > end) assert.fail(`timed out waiting for ${what}`)
    await sleep(20)
  }
}
const isAlive = pid => {
  try {
    process.kill(pid, 0)
    return true
  } catch {
    return false
  }
}
const looksOf = what => box.calls().filter(c => c.includes(what)).length
const looks = (n, what = 'pods') => {
  const was = looksOf(what)
  return until(`${n} more looks`, () => looksOf(what) >= was + n)
}
const saidTimes = text => said.filter(m => m === text).length
const allClosed = () => until('every stream to close', () => saidTimes('log stream closed') === saidTimes('log stream opened'))
const logCalls = () => box.calls().filter(c => c.includes('logs'))
const ask = (q, o = {}) => ({ query: parseQuery(q), levels: null, from: null, to: null, previous: false, limit: 50, ...o })

function watch(place) {
  const seen = { lines: /** @type {any[]} */ ([]), problems: /** @type {any[]} */ ([]) }
  const o = hub.open(parsePlace(place), e => {
    if (e.type === 'lines') seen.lines.push(...e.lines)
    else if (e.type === 'problem') seen.problems.push(e.problem)
  })
  return { ...o, seen, has: text => seen.lines.some(l => l.text.includes(text)) }
}
const serve = (...pods) =>
  box.cluster(c => {
    c.workloads[STORE] = [{ kind: 'Deployment', name: 'web', image: 'web:1', replicas: pods.length, pods: pods.map(p => ({ ready: [1, 1], status: 'Running', restarts: 0, made: Date.now() - 30 * MIN, hash: '7b9d4c5f6', containers: ['web'], ...p })) }]
  })

beforeEach(() => {
  box = fakeLogs()
  only = []
  kubeconfig = ''
  shift = 0
  said = []
  starts = 0
  forgetContexts()
  Object.assign(process.env, box.env, { PATH: `${box.bin}:${path}` })
  timing = { ...TIMING, poll: 250, quietPoll: 250, steady: 900, list: 800, retry: 60, retryMost: 400, settle: 120, settleMost: 3000, flush: 30, linger: 200, search: 8000 }
  hub = logHub({ run, start: (...a) => (starts++, startStream(...a)), now: () => Date.now() + shift, log, kubeconfig: () => kubeconfig, contexts: () => only, timing }, () => null)
  box.cluster(() => petstore())
  box.docker(d => ({ ...d, containers: composeStack() }))
})
afterEach(async () => {
  hub.close()
  try {
    await allClosed()
  } finally {
    process.env.PATH = path
    box.cleanup()
  }
})

test('pods with init containers are followed, however many that makes', async () => {
  serve(...Array.from({ length: 31 }, (_, i) => ({ name: `web-7b9d4c5f6-${i.toString(36).padStart(5, '0')}`, init: ['setup'] })))
  box.podLog(STORE, 'web-7b9d4c5f6-00000', 'web', Date.now(), 'hello from the first')
  const s = watch(`${STORE}/web`)
  await until('its line', () => s.has('hello from the first'))
  assert.equal(s.stream.problem, null)
})

test('logs that cannot be read are a problem, not an empty stream, and the problem clears', async () => {
  serve({ name: POD })
  box.cluster(c => void (c.noLogs = [PROD]))
  box.podLog(STORE, POD, 'web', Date.now(), 'hidden for now')
  const s = watch(`${STORE}/web`)
  await until('the problem', () => /cannot get resource "pods\/log"/.test(s.stream.problem ?? ''))
  const [began, reads] = [Date.now(), logCalls().length]
  await until('six more reads', () => logCalls().length >= reads + 6)
  assert.match(s.stream.problem, /forbidden/, 'a working pod list does not clear it')
  assert.ok(Date.now() - began >= 1500, `it backs off: six more reads took ${Date.now() - began} ms`)
  box.cluster(c => void (c.noLogs = []))
  await until('its line', () => s.has('hidden for now'))
  await until('it to clear', () => s.stream.problem === null)
})

test('a Docker log driver that cannot be read is a problem too', async () => {
  box.docker(d => void (d.containers[0].noread = true))
  const s = watch('local/petstore/api')
  await until('the problem', () => /does not support reading/.test(s.stream.problem ?? ''))
  await looks(4, 'ps')
  assert.match(s.stream.problem, /does not support reading/)
  assert.deepEqual(s.seen.problems.filter(p => p === null), [], 'a look at the containers does not clear it')
})

test('a pod deleted and made again under the same name is followed', async () => {
  box.cluster(c => {
    c.workloads[STORE] = [{ kind: 'StatefulSet', name: 'web', replicas: 2, pods: ['web-0', 'web-1'].map(name => ({ name, ready: [1, 1], status: 'Running', restarts: 0, made: Date.now() - 30 * MIN, containers: ['web'] })) }]
  })
  const s = watch(`${STORE}/web`)
  box.podLog(STORE, 'web-1', 'web', Date.now(), 'first life')
  await until('the first pod', () => s.has('first life'))
  box.cluster(c => void (c.workloads[STORE][0].pods[1].made = Date.now()))
  await until('the change', () => s.has('1 was replaced'))
  box.podLog(STORE, 'web-1', 'web', Date.now(), 'second life')
  await until('the new pod', () => s.has('second life'))
  assert.equal(s.seen.lines.filter(l => l.text === 'first life').length, 1)
})

test('a pod that could not pull its image is followed once it runs', async () => {
  serve({ name: POD }, { name: 'web-7b9d4c5f6-bbbbb', status: 'ImagePullBackOff', ready: [0, 1] })
  const s = watch(`${STORE}/web`)
  box.podLog(STORE, POD, 'web', Date.now(), 'the one that runs')
  await until('the running pod', () => s.has('the one that runs'))
  box.cluster(c => void Object.assign(c.workloads[STORE][0].pods[1], { status: 'Running', ready: [1, 1] }))
  box.podLog(STORE, 'web-7b9d4c5f6-bbbbb', 'web', Date.now(), 'pulled at last')
  await until('the pulled pod', () => s.has('pulled at last'))
  assert.equal(s.stream.problem, null, 'waiting to start is not a problem')
})

test('a crashed pod is read once, not over and over', async () => {
  serve({ name: POD, status: 'CrashLoopBackOff', ready: [0, 1], restarts: 4 })
  box.podLog(STORE, POD, 'web', Date.now(), 'why it crashed')
  const s = watch(`${STORE}/web`)
  await until('its last words', () => s.has('why it crashed'))
  await looks(5)
  assert.equal(logCalls().length, 1)
})

test('after the cluster was away nothing comes twice, and what was missed arrives', async () => {
  serve({ name: POD })
  const now = Date.now()
  for (let i = 0; i < 60; i++) box.podLog(STORE, POD, 'web', now - 20 * MIN + i * 15_000, `before ${i}`)
  const s = watch(`${STORE}/web`)
  await until('the first lines', () => s.has('before 59'))
  box.cluster(c => void c.down.push(PROD))
  await until('the problem', () => s.stream.problem)
  for (const pid of box.pids()) process.kill(pid, 'SIGTERM')
  box.podLog(STORE, POD, 'web', Date.now(), 'said while away')
  shift = 15 * MIN
  const tried = box.calls().length
  await until('three more tries', () => box.calls().length >= tried + 3)
  box.cluster(c => void (c.down = []))
  await until('what was missed', () => s.has('said while away'))
  await looks(2)
  const texts = s.stream.lines.map(l => l.text)
  assert.equal(new Set(texts).size, texts.length)
  const since = logCalls().at(-1).find(a => a.startsWith('--since-time='))
  assert.ok(Date.parse(since.slice(13)) > now - 30_000 - 6 * MIN, `it asks from the newest line it had: ${since}`)
})

test('closing a stream stops its process, in the middle of a restart too', async () => {
  serve({ name: POD })
  const s = watch(`${STORE}/web`)
  const d = watch('local/petstore/api')
  await until('both processes', () => box.pids().length >= 2)
  box.cluster(c => {
    c.slowPod = 900
    Object.assign(c.workloads[STORE][0].pods[0], { restarts: 1, last: { reason: 'Error', exit: 1, at: Date.now() } })
  })
  await until('it to ask why', () => box.calls().some(c => c.some(a => a.includes('lastState'))))
  s.close()
  d.close()
  await until('both streams to be let go', () => !hub.opened().length)
  const started = starts
  await until('every process to end', () => box.pids().every(pid => !isAlive(pid)))
  await allClosed()
  assert.equal(starts, started, 'none is started after the close')
  assert.ok(box.pids().every(pid => !isAlive(pid)), 'none is started after the close')
})

test('a context that stops being allowed is dropped from an open stream', async () => {
  const s = watch(WORKER)
  await until('a process', () => box.pids().length)
  only = [STAGE]
  await until('the problem', () => /isn’t one of the kubectl contexts/.test(s.stream.problem ?? ''))
  await until('its process to end', () => box.pids().every(pid => !isAlive(pid)))
  forgetContexts()
  const before = box.calls().length
  const again = watch(`${STORE}/petstore-api`)
  await until('the refusal', () => /isn’t one of the kubectl contexts/.test(again.stream.problem ?? ''))
  assert.ok(!box.calls().slice(before).some(c => c.includes('--context=prod-1')))
})

test('the kubeconfig from Settings goes with every command, and an expired login says so', async () => {
  kubeconfig = '/tmp/other-config'
  box.cluster(c => void (c.locked = [STAGE]))
  const s = watch(WORKER)
  await until('a process', () => box.pids().length)
  assert.ok(box.calls().every(c => c.includes('--kubeconfig=/tmp/other-config')))
  assert.match((await hub.choices(parsePlace(STAGE))).problem, /Log in to stage-1 again/)
  s.close()
})

test('Docker: a container that starts and crashes between two looks is read in full', async () => {
  box.docker(d => void Object.assign(d.containers[1], { state: 'exited', exit: 0, says: 'Exited (0) 1 hour ago' }))
  const s = watch('local/petstore/worker')
  await s.stream.settled()
  await looks(2, 'ps')
  box.dockerLog('petstore-worker-1', Date.now(), 'Traceback: no database')
  box.docker(d => void Object.assign(d.containers[1], { startedAt: new Date().toISOString(), exit: 1, says: 'Exited (1) 1 second ago' }))
  await until('its last words', () => s.has('Traceback: no database'))
  await until('the event', () => s.has('worker started and stopped again, exit 1'))
})

test('Docker: a container made again is read from its first line', async () => {
  const s = watch('local/petstore/worker')
  await s.stream.settled()
  await looks(2, 'ps')
  const at = Date.now()
  for (let i = 0; i < 2500; i++) box.dockerLog('petstore-worker-1', at + i / 10, `start ${i}`)
  box.docker(d => void Object.assign(d.containers[1], { id: 'b3'.padEnd(12, '0'), startedAt: new Date(at).toISOString() }))
  await until('its last line', () => s.has('start 2499'))
  assert.equal(new Set(s.seen.lines.filter(l => l.text.startsWith('start ')).map(l => l.text)).size, 2500)
})

test('text after a bare carriage return is kept', async () => {
  const s = watch('local/petstore/worker')
  await s.stream.settled()
  box.dockerLog('petstore-worker-1', Date.now(), 'pulling 10%\rpulling 50%\rERROR disk full')
  const l = await until('the line', () => s.seen.lines.find(x => x.text.includes('pulling')))
  assert.deepEqual([l.text, l.level], ['pulling 10% pulling 50% ERROR disk full', 'error'])
})

test('search: more than it can read keeps the newest lines, and says what it left out', async () => {
  const now = Date.now()
  const big = 'x'.repeat(60_000)
  for (let i = 0; i < 400; i++) box.dockerLog('petstore-worker-1', now - 600 * MIN + i * MIN, `old ${i} ${big}`)
  box.dockerLog('petstore-worker-1', now - 1000, 'level=error msg="the newest line"')
  const place = parsePlace('local/petstore/worker')
  const r = await hub.search(place, ask('newest'))
  assert.equal(r.total, 1)
  assert.deepEqual([r.isCut, /read only from/.test(r.why)], [true, true])
  const before = await hub.earlier(place, now - 590 * MIN, 5, { query: parseQuery('old'), levels: null })
  assert.ok(before.lines.length >= 5)
})

test('search: a container that could not be read is told, beside the lines of the others', async () => {
  box.docker(d => void (d.containers[0].noread = true))
  box.dockerLog('petstore-worker-1', Date.now(), 'all is well')
  const r = await hub.search(parsePlace('local/petstore'), ask(''))
  assert.deepEqual([r.total, r.searched.n, r.searched.of, r.isCut], [1, 2, 3, true])
  assert.match(r.why, /Couldn’t read one container: .*does not support reading/)
})

test('search: a cron job’s last run', async () => {
  box.podLog(STORE, 'nightly-cleanup-1-x1x1x', 'cleanup', Date.now(), 'removed 40 files')
  assert.equal((await hub.search(parsePlace(`${STORE}/cronjob:nightly-cleanup`), ask('removed'))).total, 1)
})

test('Kubernetes events: the scheduler’s have a time, a long one stays whole, and a refusal is told', async () => {
  const at = Date.now() - MIN
  box.cluster(c => {
    c.events.push({ about: 'upload-worker', at, type: 'Warning', reason: 'FailedScheduling', isScheduler: true, text: '0/3 nodes are available' })
    c.events.push({ about: 'upload-worker', at: at - 1000, type: 'Warning', reason: 'Unhealthy', text: 'Readiness probe failed:\nconnection refused' })
  })
  const o = { pods: false, events: true, find: '' }
  const { events, eventsProblem } = await hub.details(parsePlace(WORKER), o)
  assert.equal(events[0].text, 'FailedScheduling: 0/3 nodes are available')
  assert.equal(events[0].at, at)
  assert.ok(events.some(e => e.text === 'Unhealthy: Readiness probe failed: connection refused'))
  assert.equal(eventsProblem, null)
  box.cluster(c => void (c.noEvents = [PROD]))
  assert.match((await hub.details(parsePlace(WORKER), o)).eventsProblem, /cannot list resource "events"/)
})

const B = 'web-7b9d4c5f6-bbbbb'
test('a pod that can’t be read for a while gives all it said once it can, while the others go on', async () => {
  serve({ name: POD }, { name: B })
  const s = watch(`${STORE}/web`)
  box.podLog(STORE, POD, 'web', Date.now(), 'a first')
  box.podLog(STORE, B, 'web', Date.now(), 'b first')
  await until('both', () => s.has('a first') && s.has('b first'))
  const away = Date.now()
  box.cluster(c => void (c.lostPods = [POD]))
  for (const pid of box.pids()) process.kill(pid, 'SIGTERM')
  box.podLog(STORE, POD, 'web', away + 1, 'a during')
  for (let i = 0; i < 12; i++) {
    shift += 30_000
    box.podLog(STORE, B, 'web', Date.now() + shift, `b ${i}`)
    await until('b to go on', () => s.has(`b ${i}`))
    await looks(1)
  }
  assert.ok(!s.has('a during'))
  box.cluster(c => void (c.lostPods = []))
  await until('what a said', () => s.has('a during'), 10_000)
  const texts = s.stream.lines.filter(l => l.kind === 'line').map(l => l.text)
  assert.equal(new Set(texts).size, texts.length)
})

test('a read that fails slowly stays a problem all the while', async () => {
  timing.steady = 30_000
  serve({ name: POD })
  box.cluster(c => Object.assign(c, { lostPods: [POD], slowLoss: 600 }))
  const s = watch(`${STORE}/web`)
  await until('the problem', () => /i\/o timeout/.test(s.stream.problem ?? ''))
  const reads = logCalls().length
  await until('three more reads', () => logCalls().length >= reads + 3)
  assert.deepEqual(s.seen.problems.filter(p => p === null), [])
  box.cluster(c => void (c.workloads[STORE][0].pods = []))
  await until('it to clear with nothing left to read', () => s.stream.problem === null)
})

test('search: one pod that can’t be read does not hide that the others were quiet, nor their older lines', async () => {
  serve({ name: POD }, { name: B })
  box.cluster(c => void (c.lostPods = [POD]))
  for (let i = 0; i < 10; i++) box.podLog(STORE, B, 'web', Date.now() - 130 * MIN + i, `old ${i}`)
  const place = parsePlace(`${STORE}/web`)
  const r = await hub.search(place, ask('', { from: Date.now() - 15 * MIN }))
  assert.deepEqual([r.total, r.isCut, /Couldn’t read one container/.test(r.why)], [0, true, true])
  assert.equal((await hub.earlier(place, Date.now(), 5, { query: parseQuery(''), levels: null })).lines.length, 5)
})

test('search: lines after the range are not read to the end', async () => {
  serve({ name: POD })
  const now = Date.now()
  for (let i = 0; i < 20; i++) box.podLog(STORE, POD, 'web', now - 60 * MIN + i, `wanted ${i}`)
  box.podLog(STORE, POD, 'web', now - 30 * MIN, 'x'.repeat(21 << 20))
  box.podLog(STORE, POD, 'web', now, 'the end')
  const r = await hub.search(parsePlace(`${STORE}/web`), ask('', { from: now - 70 * MIN, to: now - 50 * MIN }))
  assert.deepEqual([r.total, r.isCut, r.why], [20, false, null])
})

test('a burst bigger than what a stream keeps still reaches every listener', async () => {
  const s = watch('local/petstore/worker')
  await s.stream.settled()
  const at = Date.now()
  const stamp = t => `${new Date(t).toISOString().slice(0, -1)}000000Z`
  box.dockerLog('petstore-worker-1', at, Array.from({ length: 6000 }, (_, i) => `burst ${i}`).join(`\n${stamp(at)} `))
  await until('the last of it', () => s.has('burst 5999'), 15_000)
  assert.equal(s.seen.lines.filter(l => l.text.startsWith('burst ')).length, 6000)
  assert.ok(s.stream.lines.length <= 5500)
})

test('Docker: a first read that failed is tried again from a tail, not from the start of time', async () => {
  box.docker(d => void (d.containers[1].noread = true))
  const s = watch('local/petstore/worker')
  await until('the problem', () => s.stream.problem)
  box.docker(d => void (d.containers[1].noread = false))
  box.dockerLog('petstore-worker-1', Date.now(), 'readable again')
  await until('the line', () => s.has('readable again'))
  const reads = box.calls().filter(c => c[1] === 'logs')
  assert.ok(reads.every(c => c.includes('--tail') && c[c.indexOf('--tail') + 1] !== 'all'), JSON.stringify(reads.map(c => c.slice(2, 7))))
})

test('search: a time range over many pods with init containers reads every pod', async () => {
  serve(...Array.from({ length: 12 }, (_, i) => ({ name: `web-7b9d4c5f6-${i.toString(36).padStart(5, '0')}`, init: ['setup'], made: Date.now() - (30 - i) * MIN })))
  const now = Date.now()
  for (let i = 0; i < 12; i++) {
    const pod = `web-7b9d4c5f6-${i.toString(36).padStart(5, '0')}`
    box.podLog(STORE, pod, 'setup', now, 'set up')
    box.podLog(STORE, pod, 'web', now - 10 * MIN, `in range ${i}`)
    box.podLog(STORE, pod, 'web', now, `after ${i}`)
  }
  const r = await hub.search(parsePlace(`${STORE}/web`), ask('in range', { from: now - 15 * MIN, to: now - 5 * MIN }))
  assert.equal(r.total, 12)
})
