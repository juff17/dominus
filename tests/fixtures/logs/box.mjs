import { appendFileSync, chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'

const HERE = import.meta.dirname

export function fakeLogs(root = mkdtempSync(join(tmpdir(), 'dominus-logs-'))) {
  const dir = join(root, 'logs-world')
  const bin = join(root, 'logs-bin')
  mkdirSync(dir, { recursive: true })
  mkdirSync(bin, { recursive: true })
  for (const name of ['kubectl', 'docker']) {
    writeFileSync(join(bin, name), `#!/bin/sh\nexec "${process.execPath}" "${join(HERE, `fake-${name}.mjs`)}" "$@"\n`)
    chmodSync(join(bin, name), 0o755)
  }
  const calls = join(root, 'logs-calls')
  const save = (file, value) => {
    const path = join(dir, file)
    writeFileSync(`${path}.tmp`, JSON.stringify(value))
    renameSync(`${path}.tmp`, path)
  }
  const load = file => JSON.parse(readFileSync(join(dir, file), 'utf8'))
  const append = (path, at, text) => {
    mkdirSync(dirname(path), { recursive: true })
    appendFileSync(path, `${typeof at === 'number' ? `${new Date(at).toISOString().slice(0, -1)}000000Z` : at} ${text}\n`)
  }
  save('cluster.json', { contexts: [], namespaces: {}, workloads: {} })
  save('docker.json', { containers: [] })
  return {
    root,
    dir,
    bin,
    env: { FAKE_LOGS_DIR: dir, FAKE_LOGS_CALLS: calls },
    cluster: change => {
      const c = load('cluster.json')
      save('cluster.json', change(c) ?? c)
    },
    docker: change => {
      const d = load('docker.json')
      save('docker.json', change(d) ?? d)
    },
    podLog: (where, pod, container, at, text) => append(join(dir, where, pod, `${container}.log`), at, text),
    dockerLog: (name, at, text) => append(join(dir, 'docker', `${name}.log`), at, text),
    calls: () => (existsSync(calls) ? readFileSync(calls, 'utf8').split('\n').filter(Boolean).map(l => JSON.parse(l)) : []),
    pids: () => (existsSync(join(dir, 'pids')) ? readFileSync(join(dir, 'pids'), 'utf8').split('\n').filter(Boolean).map(Number) : []),
    cleanup: () => rmSync(root, { recursive: true, force: true, maxRetries: 3 }),
  }
}

export const MIN = 60_000

export function photocraft(now = Date.now()) {
  const hash = '7b9d4c5f6'
  const old = '3f2c1ab9d'
  const pod = (id, h, o = {}) => ({ name: `upscale-worker-${h}-${id}`, ready: [1, 1], status: 'Running', restarts: 0, made: now - 6 * MIN, hash: h, containers: ['worker'], ...o })
  return {
    contexts: ['prod-eu', 'stage-eu', 'qa'],
    down: ['qa'],
    namespaces: { 'prod-eu': ['payments', 'photocraft'], 'stage-eu': ['photocraft'] },
    events: [
      { about: `upscale-worker-${hash}-tq7zz`, at: now - 2 * MIN, type: 'Warning', reason: 'BackOff', n: 14, text: 'Back-off restarting failed container worker' },
      { about: 'upscale-worker', at: now - 6 * MIN, type: 'Normal', reason: 'ScalingReplicaSet', text: `Scaled up replica set upscale-worker-${hash} to 3` },
    ],
    workloads: {
      'prod-eu/photocraft': [
        {
          kind: 'Deployment',
          name: 'upscale-worker',
          image: 'registry.example.com/upscale:8d41e07',
          replicas: 3,
          updated: 3,
          total: 4,
          progress: { reason: 'ReplicaSetUpdated', at: now - 5 * MIN },
          pods: [pod('k2xaa', hash), pod('p8mbb', hash), pod('tq7zz', hash, { ready: [0, 1], status: 'CrashLoopBackOff', restarts: 2, last: { reason: 'OOMKilled', exit: 137, at: now - 2 * MIN } }), pod('hn4cc', old, { made: now - 48 * 60 * MIN })],
        },
        { kind: 'Deployment', name: 'photocraft-api', image: 'registry.example.com/api:1.8.2', replicas: 2, pods: ['aaaaa', 'bbbbb'].map(id => ({ name: `photocraft-api-5f6d7-${id}`, ready: [1, 1], status: 'Running', restarts: 0, made: now - 300 * MIN, hash: '5f6d7', containers: ['api', 'proxy'] })) },
        { kind: 'StatefulSet', name: 'redis-cache', image: 'redis:8', replicas: 1, pods: [{ name: 'redis-cache-0', ready: [1, 1], status: 'Running', restarts: 0, made: now - 9000 * MIN, containers: ['redis'] }] },
        { kind: 'CronJob', name: 'nightly-cleanup', image: 'cleanup:2', jobs: ['nightly-cleanup-1'], pods: [{ name: 'nightly-cleanup-1-x1x1x', ready: [0, 1], status: 'Completed', restarts: 0, made: now - 700 * MIN, containers: ['cleanup'] }] },
      ],
      'prod-eu/payments': [{ kind: 'Deployment', name: 'render-farm', hash: '9c8b7', image: 'farm:5', many: 5000, bad: 31, starting: 49 }],
      'stage-eu/photocraft': [{ kind: 'Deployment', name: 'upscale-worker', image: 'registry.example.com/upscale:9e0f1', replicas: 1, pods: [{ name: 'upscale-worker-aa11-zzzzz', ready: [1, 1], status: 'Running', restarts: 0, made: now - 30 * MIN, hash: 'aa11', containers: ['worker'] }] }],
    },
  }
}

export function composeStack(folder = '/srv/photocraft') {
  const c = (id, service, o = {}) => ({ id: id.padEnd(12, '0'), name: `photocraft-${service}-1`, state: 'running', says: 'Up 2 hours', image: `photocraft-${service}:dev`, project: 'photocraft', service, folder, n: '1', startedAt: '2026-12-16T10:00:00Z', ...o })
  return [c('a1', 'api'), c('b2', 'worker'), c('c3', 'postgres', { image: 'postgres:18', says: 'Up 2 hours (healthy)' }), { id: 'd40000000000', name: 'scratch-db', state: 'exited', says: 'Exited (0) 3 days ago', image: 'postgres:15', startedAt: '2026-12-13T10:00:00Z' }]
}

export function withLogs(w, { pace = '0.05', now = Date.now(), isQuiet = false } = {}) {
  const box = fakeLogs(w.root)
  Object.assign(w.env, box.env, { PATH: `${box.bin}:${w.env.PATH}`, DOMINUS_LOGS_PACE: pace })
  box.cluster(() => photocraft(now))
  box.docker(d => ({ ...d, containers: composeStack(join(w.root, 'projects', 'web')) }))
  if (!isQuiet) fill(box, now)
  return box
}

export const PODS = { k2x: 'upscale-worker-7b9d4c5f6-k2xaa', p8m: 'upscale-worker-7b9d4c5f6-p8mbb', tq7: 'upscale-worker-7b9d4c5f6-tq7zz', hn4: 'upscale-worker-3f2c1ab9d-hn4cc' }
export const PHOTO = 'prod-eu/photocraft'

export function fill(box, now) {
  const at = s => now - 60_000 + s * 1000
  const say = (pod, s, text) => box.podLog(PHOTO, PODS[pod], 'worker', at(s), text)
  for (let i = 0; i < 12; i++) {
    say('k2x', i * 4, `upscale tile grid=2x2 job.scale=2 mem_mb=${270 + i}`)
    say('hn4', i * 4 + 1, `heartbeat ok queue_depth=${14 - i}`)
  }
  say('p8m', 2, 's3 slow bucket=renders ms=2911 level=warn')
  say('tq7', 20, '{"level":"info","msg":"job picked up","job":{"id":"7c1e9a2","scale":4,"source":{"bucket":"renders","region":"eu-west-1"}},"attempt":2}')
  say('tq7', 26, 'level=warn msg="memory high" mem_mb=497 limit_mb=512')
  say('tq7', 27, 'level=error msg="worker killed" signal=9 reason=OOMKilled')
  say('p8m', 33, 'TimeoutError: S3 GetObject exceeded 10s bucket=renders key=c30e9fd')
  for (let i = 1; i <= 6; i++) say('p8m', 33 + i / 1000, `    at step${i} (worker/tiles.py:${50 + i})`)
  say('p8m', 34, 'level=warn msg="job retry scheduled" id=2f90d18 attempt=2 delay=15s')
  for (const pod of ['aaaaa', 'bbbbb'])
    for (let i = 0; i < 8; i++) box.podLog(PHOTO, `photocraft-api-5f6d7-${pod}`, 'api', at(i * 5 + 0.5), i === 5 ? 'worker lost job=7c1e9a2 pod=tq7zz status=502' : `GET /v1/renders/${i} status=200 ms=${10 + i}`)
  box.dockerLog('photocraft-api-1', at(3), '{"level":"info","msg":"POST /v1/render","http":{"request":{"path":"/v1/render","headers":{"host":"localhost"}},"status":202},"tenant":4410}')
  box.dockerLog('photocraft-api-1', at(9), '{"level":"error","msg":"HTTP 502 from worker","http":{"status":502},"tenant":4410}')
  box.dockerLog('photocraft-worker-1', at(8), 'ConnectionResetError: model server closed the socket')
  box.dockerLog('photocraft-worker-1', at(12), 'heartbeat ok queue_depth=0')
}

export const LONG_CONTEXT = 'arn:aws:eks:eu-west-1:123456789012:cluster/photocraft-production-european-customers'
export const LONG_WORK = 'nightly-payments-ledger-reconciliation-retry-worker-for-late-exports'
export function addLong(box, now = Date.now()) {
  const pod = `${LONG_WORK.slice(0, 50)}-6c9f8d7b5c-zz9zz`
  box.cluster(c => {
    c.contexts.push(LONG_CONTEXT)
    c.namespaces[LONG_CONTEXT] = ['payments-ledger-and-reconciliation-services']
    c.workloads[`${LONG_CONTEXT}/payments-ledger-and-reconciliation-services`] = [{ kind: 'Deployment', name: LONG_WORK, image: 'registry.example.com/a/b/c:2026-12-16-release-candidate-with-a-long-tag', replicas: 1, pods: [{ name: pod, ready: [1, 1], status: 'Running', restarts: 0, made: now - 60_000, hash: '6c9f8d7b5c', containers: ['reconciliation-retry-worker'] }] }]
  })
  const where = `${LONG_CONTEXT}/payments-ledger-and-reconciliation-services`
  box.podLog(where, pod, 'reconciliation-retry-worker', now - 9000, `one word ${'x'.repeat(3000)} end`)
  box.podLog(where, pod, 'reconciliation-retry-worker', now - 8000, `${'many short words that wrap '.repeat(40)}end`)
  box.podLog(where, pod, 'reconciliation-retry-worker', now - 7000, JSON.stringify({ level: 'error', msg: 'nested', a: { very: { deeply: { nested: { field: { name: 'that keeps going', url: `https://example.com/${'path/'.repeat(60)}` } } } } } }))
  return `${LONG_CONTEXT.replace('/', '%2F')}/payments-ledger-and-reconciliation-services/${LONG_WORK}`
}
