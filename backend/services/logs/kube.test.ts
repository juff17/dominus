import assert from 'node:assert/strict'
import { test } from 'node:test'
import { ageS, chooseFollowed, kubeStatus, parseTable, readPods, readWorkload, selectorOf, shortPod, splitPrefix } from './kube.ts'
import { parsePlace } from '../../core/log-place.ts'
import type { Unit } from './types.ts'

const PODS = `NAME                               READY   STATUS              RESTARTS        AGE     POD-TEMPLATE-HASH   CONTROLLER-REVISION-HASH
upload-worker-7b9d4c5f6-k2xaa      1/1     Running             0               6m12s   7b9d4c5f6
upload-worker-7b9d4c5f6-tq7zz      0/1     CrashLoopBackOff    2 (5m ago)      6m12s   7b9d4c5f6
upload-worker-7b9d4c5f6-new11      0/2     ContainerCreating   0               3s      7b9d4c5f6
upload-worker-3f2c1ab9d-hn4cc      1/1     Running             1 (2d3h ago)    5d2h    3f2c1ab9d
`

test('the pod table is read by its columns, so a restart’s age does not shift them', () => {
  const units = readPods(PODS, 'upload-worker')
  assert.deepEqual(units.map(u => [u.short, u.group, u.ready, u.isStarted, u.restarts, u.containers, u.hash]), [
    ['k2xaa', 'ready', true, true, 0, 1, '7b9d4c5f6'],
    ['tq7zz', 'crash', false, true, 2, 1, '7b9d4c5f6'],
    ['new11', 'starting', false, false, 0, 2, '7b9d4c5f6'],
    ['hn4cc', 'ready', true, true, 1, 1, '3f2c1ab9d'],
  ])
  assert.equal(units[3]?.ageS, 5 * 86_400 + 7200)
  assert.deepEqual(parseTable(''), [])
})

test('ages, short names and log prefixes', () => {
  assert.equal(ageS('3h12m'), 3 * 3600 + 720)
  assert.equal(shortPod('redis-cache-0', 'redis-cache'), '0')
  assert.equal(shortPod('other', 'api'), 'other')
  assert.deepEqual(splitPrefix('[pod/api-1/proxy] 2026-12-16T14:40:13Z [info] hi'), { pod: 'api-1', container: 'proxy', rest: '2026-12-16T14:40:13Z [info] hi' })
  assert.equal(splitPrefix('error: no'), null)
})

test('a selector keeps its expressions', () => {
  assert.equal(selectorOf({ selector: { matchLabels: { app: 'x' }, matchExpressions: [{ key: 'tier', operator: 'In', values: ['a', 'b'] }, { key: 'old', operator: 'DoesNotExist' }] } }), 'app=x,tier in (a,b),!old')
})

const deployment = (status: object, o: object = {}) => readWorkload({ kind: 'Deployment', metadata: { name: 'w', generation: 2 }, spec: { replicas: 3, selector: { matchLabels: { app: 'w' } }, template: { spec: { containers: [{ image: 'reg:5000/up/scale:8d41e07@sha256:aa' }] } } }, status: { observedGeneration: 2, ...status }, ...o })
const DONE = { type: 'Progressing', reason: 'NewReplicaSetAvailable', lastUpdateTime: '2026-12-16T14:00:00Z' }
const GOING = { type: 'Progressing', reason: 'ReplicaSetUpdated', lastUpdateTime: '2026-12-16T14:35:00Z' }

test('a rollout is under way until every pod is new and available', () => {
  assert.equal(deployment({ replicas: 3, updatedReplicas: 3, readyReplicas: 3, availableReplicas: 3, conditions: [DONE] })?.rollout, null)
  assert.ok(deployment({ replicas: 4, updatedReplicas: 3, readyReplicas: 3, availableReplicas: 3, conditions: [GOING] })?.rollout)
  assert.ok(deployment({ replicas: 3, updatedReplicas: 3, readyReplicas: 2, availableReplicas: 2, conditions: [GOING] })?.rollout)
  assert.equal(deployment({ replicas: 3, updatedReplicas: 3, readyReplicas: 2, availableReplicas: 2, conditions: [DONE] })?.rollout, null, 'a pod that crashed later is not a rollout')
  assert.equal(deployment({ replicas: 3, updatedReplicas: 3, readyReplicas: 3, availableReplicas: 3, conditions: [DONE] })?.version, '8d41e07')
})

test('the bar says what is wrong in a few words, or how many are ready', () => {
  const now = Date.parse('2026-12-16T14:40:00Z')
  const say = (f: ReturnType<typeof deployment>, progressAt = now) => kubeStatus(parsePlace('prod-1/ns/w'), f, null, { now, progressAt, stalledMs: 180_000, following: null, restarted: null, code: null })
  const rolling = deployment({ replicas: 4, updatedReplicas: 3, readyReplicas: 3, availableReplicas: 3, conditions: [GOING] })
  assert.equal(say(rolling, now - 60_000).say, 'Rolling out, finishing')
  const stalled = say(rolling, now - 5 * 60_000)
  assert.deepEqual([stalled.say, stalled.tone, stalled.rollout?.state], ['Rollout stalled 5m', 'warn', 'stalled'])
  assert.equal(say(deployment({ replicas: 3, updatedReplicas: 3, readyReplicas: 3, availableReplicas: 3, conditions: [DONE] })).say, '3 ready')
  const down = say(deployment({ replicas: 3, updatedReplicas: 3, conditions: [DONE] }))
  assert.deepEqual([down.say, down.tone], ['3 of 3 not ready', 'bad'])
})

test('a big service: pods in trouble are followed first, then the newest, up to 50 containers', () => {
  const unit = (pod: string, o: Partial<Unit>): Unit => ({ pod, short: pod, containers: 1, ready: true, isStarted: true, isRunning: true, group: 'ready', groupName: 'Ready', tone: 'ok', say: '', restarts: 0, ageS: 0, hash: '', ...o })
  const units = [...Array.from({ length: 5000 }, (_, i) => unit(`ok${i}`, { ageS: i + 10 })), unit('sick', { tone: 'bad', ageS: 99_999 }), unit('waiting', { isStarted: false, tone: 'warn' })]
  const got = chooseFollowed(units).map(u => u.pod)
  assert.equal(got.length, 50)
  assert.equal(got[0], 'sick')
  assert.deepEqual(got.slice(1, 4), ['ok0', 'ok1', 'ok2'])
  assert.ok(!got.includes('waiting'))
  assert.deepEqual(chooseFollowed(units, new Set(['ok4000'])).map(u => u.pod)[1], 'ok4000', 'one it already follows stays')
  assert.equal(chooseFollowed(units.slice(0, 50)).length, 50)
  assert.equal(chooseFollowed(units.map(u => ({ ...u, containers: 3 }))).length, 16, 'the limit counts containers, not pods')
})

test('a label or count kubectl would never print reads as empty or 0', () => {
  assert.equal(selectorOf({ selector: { matchLabels: { app: { toString: 1 } }, matchExpressions: [{ key: 't', operator: 'In', values: [{ toString: 1 }, 'a'] }] } }), 'app=,t in (,a)')
  assert.equal(readWorkload({ kind: 'constructor' }), null)
  assert.equal(readWorkload(JSON.parse('{"kind":"Deployment","spec":{"replicas":31e999}}'))?.want, 1)
  assert.equal(readWorkload({ kind: 'Deployment', spec: { replicas: 0 } })?.want, 0)
  assert.equal(readPods('NAME   READY     STATUS\nweb-1  1/1e999   Running\n', 'web')[0]?.containers, 1)
})
