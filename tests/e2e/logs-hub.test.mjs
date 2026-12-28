import assert from 'node:assert/strict'
import { after, before, test } from 'node:test'
import { setTimeout as sleep } from 'node:timers/promises'
import { parseQuery } from '../../backend/core/logline.ts'
import { logger } from '../../backend/core/log.ts'
import { run } from '../../backend/core/proc.ts'
import { logHub } from '../../backend/services/logs/hub.ts'
import { forgetContexts } from '../../backend/services/logs/kube.ts'
import { parsePlace } from '../../backend/services/logs/place.ts'
import { SlowRegex } from '../../backend/services/logs/search.ts'
import { TIMING } from '../../backend/services/logs/world.ts'
import { startStream } from '../../backend/services/watchers/logs-stream.ts'
import { MIN, composeStack, fakeLogs, petstore } from '../fixtures/logs/box.mjs'
import { PROD, STAGE, STORE, STORE_API, STORE_WORKER } from '../fixtures/names.ts'

let box
let hub
/** @type {string[]} */
let only = []
const path = process.env.PATH
const P = { k2x: 'upload-worker-7b9d4c5f6-k2xaa', p8m: 'upload-worker-7b9d4c5f6-p8mbb', tq7: 'upload-worker-7b9d4c5f6-tq7zz', hn4: 'upload-worker-3f2c1ab9d-hn4cc' }

async function until(what, fn, ms = 30_000) {
  const end = Date.now() + ms
  for (;;) {
    const v = await fn()
    if (v) return v
    if (Date.now() > end) assert.fail(`timed out waiting for ${what}`)
    await sleep(20)
  }
}

before(() => {
  box = fakeLogs()
  Object.assign(process.env, box.env, { PATH: `${box.bin}:${path}` })
  const world = { run, start: startStream, now: Date.now, log: logger('logs'), kubeconfig: () => '', contexts: () => only, timing: { ...TIMING, poll: 250, steady: 900, list: 5000, retry: 60, settleMost: 30_000, flush: 30, linger: 200, search: 8000 } }
  hub = logHub(world, () => '/home/me/projects')
  const now = Date.now()
  box.cluster(() => petstore(now))
  box.docker(d => ({ ...d, containers: composeStack() }))
  for (let i = 0; i < 40; i++) for (const [who, pod] of Object.entries(P)) box.podLog(STORE, pod, 'worker', now - 3 * MIN + i * 1000 + pod.charCodeAt(26), `tick ${who} n=${i}`)
  box.podLog(STORE, 'petstore-api-5f6d7-aaaaa', 'api', now - 60_000, 'listening on 8080')
  box.podLog(STORE, P.p8m, 'worker', now - 30_000, 'TimeoutError: S3 GetObject exceeded 10s bucket=renders')
  box.podLog(STORE, P.p8m, 'worker', now - 30_000 + 1, '    at fetch (tiles.py:52)')
  box.podLog(STORE, P.p8m, 'worker', now - 30_000 + 2, '    at run (main.py:9)')
  box.dockerLog('petstore-api-1', now - 20_000, '{"level":"warn","msg":"upload size near limit","job":{"id":"7c1e","scale":4}}')
  box.dockerLog('petstore-worker-1', now - 19_000, 'heartbeat ok queue_depth=0')
})
after(() => {
  hub.close()
  process.env.PATH = path
  box.cleanup()
})

const watch = place => {
  const seen = { lines: /** @type {any[]} */ ([]), status: /** @type {any} */ (null), problem: /** @type {any} */ (undefined) }
  const o = hub.open(parsePlace(place), e => {
    if (e.type === 'lines') seen.lines.push(...e.lines)
    else if (e.type === 'status') seen.status = e.status
    else seen.problem = e.problem
  })
  return { ...o, seen }
}

test('a deployment: every pod’s lines merged by time, traces folded, the stalled rollout told', async () => {
  const s = watch(STORE_WORKER)
  try {
    await s.stream.settled()
    await until('the status', () => s.seen.status)
    const { lines } = s.stream
    assert.equal(lines.length, 163)
    assert.deepEqual(lines.map(l => l.at), [...lines.map(l => l.at)].sort((a, b) => a - b))
    const head = lines.find(l => l.text.startsWith('TimeoutError'))
    assert.deepEqual([head.level, head.short, head.container, head.head], ['error', 'p8mbb', 'worker', null])
    assert.deepEqual(lines.filter(l => l.head === head.ref).map(l => [l.text.trim(), l.level]), [['at fetch (tiles.py:52)', 'error'], ['at run (main.py:9)', 'error']])
    assert.equal(new Set(lines.map(l => l.ref)).size, lines.length)
    assert.match(head.ref, /^L[0-9a-z]{8}$/)
    assert.equal(hub.find(head.ref).text, head.text)
    assert.deepEqual([s.seen.status.say.replace(/ \d+m$/, ''), s.seen.status.tone, s.seen.status.version, s.seen.status.code], ['Rollout stalled', 'warn', '8d41e07', '/home/me/projects'])
    assert.deepEqual(s.seen.status.notReady.map(p => [p.short, p.say]), [['tq7zz', 'CrashLoopBackOff, 2 restarts']])
    const logs = box.calls().filter(c => c.includes('logs'))
    assert.equal(logs.length, 1, 'one process follows all the pods')
  } finally {
    s.close()
  }
})

test('two readers share one stream, which closes once nobody reads it', async () => {
  const before = box.calls().filter(c => c.includes('logs')).length
  const a = watch(STORE_API)
  const b = watch(STORE_API)
  assert.equal(a.stream, b.stream)
  await a.stream.settled()
  await until('a process', () => box.calls().filter(c => c.includes('logs')).length > before)
  assert.equal(box.calls().filter(c => c.includes('logs')).length, before + 1)
  a.close()
  a.close()
  const other = watch('local/petstore/api')
  other.close()
  await until('a stream nobody reads to close', () => !hub.opened().includes('local/petstore/api'))
  assert.ok(hub.opened().includes(STORE_API))
  b.close()
  await until('it to close', () => !hub.opened().includes(STORE_API))
})

test('pods roll: no line is lost or repeated, and the change shows in the log', async () => {
  const s = watch(STORE_WORKER)
  let writing
  try {
    await s.stream.settled()
    let n = 0
    const sent = []
    const send = pod => {
      const text = `roll ${++n} from ${pod}`
      sent.push(text)
      box.podLog(STORE, pod, 'worker', Date.now(), text)
    }
    writing = setInterval(() => {
      send(P.k2x)
      send(P.p8m)
    }, 15)
    const flows = () => {
      const last = n + 2
      return until('lines written from now on', () => [last - 1, last].every(i => s.seen.lines.some(l => l.text.startsWith(`roll ${i} `))))
    }
    await flows()
    const fresh = 'upload-worker-7b9d4c5f6-new77'
    box.podLog(STORE, fresh, 'worker', Date.now(), 'roll first line of the new pod')
    sent.push('roll first line of the new pod')
    box.cluster(c => {
      const w = c.workloads[STORE][0]
      w.pods = w.pods.filter(p => p.name !== P.hn4)
      w.pods.push({ ...w.pods[0], name: fresh, made: Date.now() })
    })
    await until('the new pod', () => s.seen.lines.some(l => l.text.includes('first line of the new pod')))
    await flows()
    box.cluster(c => {
      const p = c.workloads[STORE][0].pods.find(x => x.name === P.k2x)
      Object.assign(p, { restarts: 1, last: { reason: 'OOMKilled', exit: 137, at: Date.now() } })
    })
    await until('the restart', () => s.seen.lines.some(l => l.kind === 'event' && /k2xaa restarted: OOMKilled, exit 137/.test(l.text)))
    await flows()
    clearInterval(writing)
    await until('the last line of each pod', () => sent.slice(-2).every(text => s.seen.lines.some(l => l.text === text)))
    const got = s.seen.lines.filter(l => l.kind === 'line' && l.text.startsWith('roll ')).map(l => l.text)
    assert.deepEqual([...got].sort(), [...sent].sort())
    const events = s.seen.lines.filter(l => l.kind === 'event').map(l => l.text)
    assert.ok(events.includes('new77 was added'), events.join(' | '))
    assert.ok(events.includes('hn4cc is gone'), events.join(' | '))
    assert.equal(s.stream.status.restarted.short, 'k2xaa')
  } finally {
    clearInterval(writing)
    s.close()
  }
})

test('5,000 pods: 50 are followed, the broken ones among them, and the bar asks only for the deployment', async () => {
  const s = watch('prod-1/payments/render-farm')
  try {
    await until('the status', () => s.seen.status, 15000)
    assert.deepEqual(s.seen.status.following, { n: 50, of: 5000 })
    assert.equal(s.seen.status.say, '80 of 5,000 not ready')
    const asked = what => box.calls().filter(c => c.includes('--namespace=payments') && c.includes('get') && c.includes(what)).length
    await until('more reads of the deployment than of the pods', () => asked('deployment') > asked('pods') + 1)
    const d = await hub.details(parsePlace('prod-1/payments/render-farm'), { pods: true, events: false, find: '' })
    assert.deepEqual(d.groups.map(g => [g.name, g.count, g.pods.length]), [['Crashing', 31, 20], ['Starting', 49, 20], ['Ready', 4920, 20]])
    const one = await hub.details(parsePlace('prod-1/payments/render-farm'), { pods: true, events: false, find: d.groups[2].pods[3].pod })
    assert.equal(one.groups[0].count, 1)
  } finally {
    s.close()
  }
})

test('Docker: a project’s services merged, a restart told, and nothing repeated after it', async () => {
  const s = watch('local/petstore')
  try {
    await s.stream.settled()
    await until('the status', () => s.seen.status)
    assert.deepEqual([s.seen.status.say, s.seen.status.code], ['3 up', '/srv/petstore'])
    const [api, worker] = await until('a line from each service', () => {
      const found = ['api', 'worker'].map(short => s.stream.lines.find(l => l.short === short))
      return found.every(Boolean) && found
    })
    assert.deepEqual([api.level, api.place], ['warn', 'local/petstore/api/petstore-api-1'])
    assert.deepEqual([worker.level, worker.place], ['info', 'local/petstore/worker/petstore-worker-1'])
    box.dockerLog('petstore-worker-1', Date.now(), 'last words')
    await until('its last line', () => s.seen.lines.some(l => l.text === 'last words'))
    box.docker(d => {
      Object.assign(d.containers[1], { startedAt: new Date().toISOString(), restarts: 1 })
    })
    const told = await until('the restart', () => s.seen.lines.find(l => l.kind === 'event' && /^worker stopped and was restarted by Docker/.test(l.text)))
    assert.equal(told.level, 'warn', 'a crash wakes a watcher')
    box.dockerLog('petstore-worker-1', Date.now(), 'back again')
    await until('the line after it', () => s.seen.lines.some(l => l.text === 'back again'))
    assert.equal(s.seen.lines.filter(l => l.text === 'last words').length, 1)
  } finally {
    s.close()
  }
})

test('the path: contexts, namespaces, workloads, pods and containers, one level at a time', async () => {
  const at = async p => hub.choices(p ? parsePlace(p) : null)
  const top = await at('')
  assert.deepEqual(top.choices.map(c => [c.name, c.sub]), [['local', 'Docker on this machine'], [PROD, 'kubectl context'], [STAGE, 'kubectl context'], ['qa', 'kubectl context']])
  assert.deepEqual((await at(PROD)).choices.map(c => c.name), ['payments', 'petstore'])
  assert.deepEqual((await at(STORE)).choices.map(c => [c.name, c.sub, c.meta, c.isReadable]), [
    ['nightly-cleanup', 'cronjob', 'ran 02:00', true],
    ['petstore-api', 'deployment', '2/2', true],
    ['redis-cache', 'statefulset', '1/1', true],
    ['upload-worker', 'deployment', '3/3', true],
  ])
  const pods = await at(STORE_API)
  assert.deepEqual([pods.level, pods.choices.length], ['Pod', 2])
  assert.deepEqual((await at(`prod-1/petstore/petstore-api/${pods.choices[0].id}`)).choices.map(c => c.name), ['api', 'proxy'])
  assert.deepEqual((await at('local')).choices.map(c => c.name), ['petstore', 'other containers'])
  assert.deepEqual((await at('local/petstore')).choices.map(c => c.name), ['api', 'worker', 'postgres'])
  assert.match((await at('qa')).problem, /qa isn’t answering/)
  assert.equal((await at('')).choices.at(-1).meta, 'not connected')
  assert.match((await at('nowhere/ns')).problem, /isn’t one of the kubectl contexts/)
})

test('a context the user did not allow is never asked', async () => {
  only = [STAGE]
  forgetContexts()
  try {
    const before = box.calls().length
    assert.deepEqual((await hub.choices(null)).choices.map(c => c.name), ['local', STAGE])
    await assert.rejects(hub.details(parsePlace(STORE_WORKER), { pods: true, events: true, find: '' }), /isn’t one of the kubectl contexts/)
    await assert.rejects(hub.search(parsePlace(STORE_WORKER), ask('x')), /isn’t one of the kubectl contexts/)
    assert.ok(!box.calls().slice(before).some(c => c.includes('--context=prod-1')))
  } finally {
    only = []
    forgetContexts()
  }
})

const ask = (q, o = {}) => ({ query: parseQuery(q), levels: null, from: null, to: null, previous: false, limit: 50, ...o })

test('search: grouped by message, newest lines kept, with how far back it looked, and the same refs as the stream', async () => {
  const place = parsePlace(STORE_WORKER)
  const r = await hub.search(place, ask('tick'))
  assert.equal(r.lines.length, 50)
  assert.equal(r.total, 120)
  assert.deepEqual([r.isCut, r.searched.n, r.groups.length], [false, r.searched.of, 3])
  assert.equal(r.groups.reduce((n, g) => n + g.count, 0), 120)
  assert.ok(r.reach <= r.lines[0].at)
  const err = await hub.search(place, ask('timeouterror'))
  const s = watch(STORE_WORKER)
  await s.stream.settled()
  assert.equal(s.stream.lines.find(l => l.text.startsWith('TimeoutError')).ref, err.lines[0].ref)
  s.close()
  const short = await hub.search(parsePlace('prod-1/petstore/upload-worker/p8mbb'), ask('timeouterror'))
  assert.equal(short.total, 1, 'a pod goes by its short name too')
  await assert.rejects(hub.search(parsePlace('prod-1/petstore/upload-worker/nope1'), ask('')), /no pod nope1/)
  const field = await hub.search(parsePlace('local/petstore/api'), ask('job.scale>=4'))
  assert.equal(field.total, 1)
  assert.equal((await hub.search(place, ask('', { levels: ['error'] }))).lines[0].level, 'error')
})

test('search: a time range, the run before a restart, and what it says when there is none', async () => {
  const pod = parsePlace(`prod-1/petstore/upload-worker/${P.tq7}`)
  await assert.rejects(hub.search(pod, ask('', { previous: true })), /There is no earlier run/)
  box.podLog(STORE, P.tq7, 'worker.prev', Date.now() - 5 * MIN, 'worker killed signal=9')
  assert.equal((await hub.search(pod, ask('', { previous: true }))).lines[0].text, 'worker killed signal=9')
  const all = (await hub.search(pod, ask('tick'))).lines
  const [from, to] = [all[10].at, all[19].at]
  assert.deepEqual((await hub.search(pod, ask('tick', { from, to }))).lines.map(l => l.at), all.slice(10, 20).map(l => l.at))
  await assert.rejects(hub.search(parsePlace('local/petstore/api'), ask('', { previous: true })), /Docker keeps one log/)
})

test('search: a regex that would hang Dominus is stopped', async () => {
  box.dockerLog('petstore-postgres-1', Date.now(), `${'a'.repeat(60)}!`)
  const started = performance.now()
  await assert.rejects(hub.search(parsePlace('local/petstore/postgres'), ask('/^(a+)+$/')), SlowRegex)
  assert.ok(performance.now() - started < 4000)
})

test('earlier lines come from before the first one on screen', async () => {
  const place = parsePlace(STORE_WORKER)
  const all = await hub.search(place, ask('tick', { limit: 500 }))
  const cut = all.lines[100].at
  const r = await hub.earlier(place, cut, 30, { query: parseQuery('tick'), levels: null })
  assert.equal(r.lines.length, 30)
  assert.ok(r.lines.every(l => l.at < cut))
  const say = (ago, text) => box.podLog(STORE, 'petstore-api-5f6d7-aaaaa', 'api', Date.now() - ago * MIN, text)
  say(130, 'tick long ago')
  say(1, 'tick now')
  const old = await hub.earlier(parsePlace(STORE_API), Date.now() - 2 * MIN, 30, { query: parseQuery('tick'), levels: null })
  assert.deepEqual(old.lines.map(l => l.text), ['tick long ago'], 'it looks further back until it finds some')
})

test('what cannot be read says why, and comes back by itself', async () => {
  box.docker(d => ({ ...d, isDown: true }))
  const s = watch('local/petstore/api')
  try {
    await until('the problem', () => s.seen.problem)
    assert.match(s.seen.problem, /Cannot connect to the Docker daemon/)
    box.docker(d => ({ ...d, isDown: false }))
    await until('it to clear', () => s.seen.problem === null)
    await until('its lines', () => s.stream.lines.length)
  } finally {
    s.close()
  }
})
