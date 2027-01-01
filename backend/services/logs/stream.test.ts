import assert from 'node:assert/strict'
import { EventEmitter } from 'node:events'
import { mkdtempSync, rmSync, writeFileSync, chmodSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { type TestContext, after, test } from 'node:test'
import { setTimeout as sleep } from 'node:timers/promises'
import type { LogLine } from '../../core/logline.ts'
import { logger } from '../../core/log.ts'
import type { Streaming } from './watch/logs-stream.ts'
import { logHub } from './hub.ts'
import { parsePlace } from '../../core/log-place.ts'
import { Stream } from './stream.ts'
import { TIMING } from './world.ts'
import { STORE } from '../../../tests/fixtures/names.ts'
import { stays } from '../../../tests/stays.ts'

const bin = mkdtempSync(join(tmpdir(), 'stream-bin-'))
after(() => rmSync(bin, { recursive: true, force: true }))
for (const name of ['docker', 'kubectl']) {
  writeFileSync(join(bin, name), '#!/bin/sh\nexit 99\n')
  chmodSync(join(bin, name), 0o755)
}
process.env.PATH = `${bin}:${process.env.PATH}`

const ID = 'a1'.padEnd(64, '0')
const stamp = (ms: number): string => new Date(ms).toISOString().replace('Z', '000000Z')

test('a burst bigger than what a stream keeps reaches every listener whole', async () => {
  const says: ((line: string) => void)[] = []
  const run = async (cmd: readonly string[]) =>
    cmd[1] === 'ps'
      ? { ok: true, out: `${[ID, 'proj-api-1', 'running', 'Up 2 hours', 'api:1', 'proj', 'api', '/srv', '1'].join('\t')}\n`, err: '', code: undefined }
      : { ok: true, out: `${ID}|running|2026-12-16T10:00:00Z|0|false|0\n`, err: '', code: undefined }
  const start = (_cmd: readonly string[], onLine: (line: string) => void): Streaming => {
    says.push(onLine)
    const proc = Object.assign(new EventEmitter(), { kill: () => true, stdout: null })
    return { proc, exited: new Promise(() => {}), ended: new Promise(() => {}), code: () => null, done: () => false } as unknown as Streaming
  }
  const timing = { ...TIMING, poll: 60_000, settle: 20, settleMost: 100, flush: 30 }
  const s = new Stream(parsePlace('local/proj/api'), { run, start, now: Date.now, log: logger('logs'), kubeconfig: () => '', contexts: () => [], timing } as never, () => null)
  const heard: LogLine[] = []
  s.listen(e => {
    if (e.type === 'lines') heard.push(...e.lines)
  })
  try {
    await s.settled()
    for (let i = 0; i < 50 && !says.length; i++) await sleep(10)
    const at = Date.now()
    for (let i = 0; i < 6000; i++) says[0]?.(`${stamp(at + i)} burst ${i}`)
    for (const end = Date.now() + 5000; heard.length < 6000 && Date.now() < end; ) await sleep(10)
    assert.deepEqual([heard.length, heard[0]?.text, s.lines.length], [6000, 'burst 0', 5000])
  } finally {
    s.close()
  }
})

test('a line left in a stopped process’s pipe is dropped, because the next process reads it again and it would end the replay early', async () => {
  const says: ((line: string) => void)[] = []
  let restarts = 0
  const web = { kind: 'Deployment', metadata: { name: 'web', generation: 1 }, spec: { replicas: 1, selector: { matchLabels: { app: 'web' } } }, status: { observedGeneration: 1, replicas: 1, updatedReplicas: 1, readyReplicas: 1, availableReplicas: 1 } }
  const run = async (cmd: readonly string[]) => {
    const pods = `NAME    READY   STATUS    RESTARTS   AGE\nweb-a   1/1     Running   ${restarts}          5m\n`
    const out = cmd.includes('get-contexts') ? 'prod-1\n' : cmd.includes('json') ? JSON.stringify(web) : cmd.includes('pods') ? pods : ''
    return { ok: true, out, err: '', code: undefined }
  }
  const start = (_cmd: readonly string[], onLine: (line: string) => void): Streaming => {
    says.push(onLine)
    const proc = Object.assign(new EventEmitter(), { kill: () => true, stdout: null })
    return { proc, exited: new Promise(() => {}), ended: new Promise(() => {}), code: () => null, done: () => false } as unknown as Streaming
  }
  const opened = async (n: number) => {
    for (const end = Date.now() + 5000; says.length < n && Date.now() < end; ) await sleep(10)
    assert.equal(says.length, n)
  }
  const timing = { ...TIMING, poll: 20, settle: 20, settleMost: 100, flush: 10 }
  const s = new Stream(parsePlace(`${STORE}/web`), { run, start, now: Date.now, log: logger('logs'), kubeconfig: () => '', contexts: () => [], timing } as never, () => null)
  const at = Date.now() - 5000
  const first = `[pod/web-a/web] ${stamp(at)} first`
  const last = `[pod/web-a/web] ${stamp(at + 2000)} last`
  const texts = () => s.lines.filter(l => l.kind === 'line').map(l => l.text)
  try {
    await opened(1)
    says[0]?.(first)
    restarts = 1
    await opened(2)
    says[0]?.(last)
    says[1]?.(first)
    says[1]?.(last)
    for (const end = Date.now() + 5000; texts().length < 2 && Date.now() < end; ) await sleep(10)
    await stays('each line comes once', () => texts().join() === 'first,last', 200)
  } finally {
    s.close()
  }
})

const SECOND = 1000
function kubeWorld(t: TestContext) {
  t.mock.timers.enable({ apis: ['setTimeout'] })
  let clock = Date.UTC(2026, 11, 31, 12)
  const pod = (name: string) => ({ name, ready: '1/1', status: 'Running', restarts: 0 })
  const cluster = { pods: [pod('web-a')], generation: 1, updated: 1, isDown: false }
  const gets: number[] = []
  const ends: (() => void)[] = []
  const run = async (cmd: readonly string[]) => {
    if (cmd.includes('get-contexts')) return { ok: true, out: 'prod-1\n', err: '', code: undefined }
    gets.push(clock)
    if (cluster.isDown) return { ok: false, out: '', err: 'i/o timeout', code: undefined }
    const n = cluster.pods.length
    const web = { kind: 'Deployment', metadata: { name: 'web', generation: cluster.generation }, spec: { replicas: n, selector: { matchLabels: { app: 'web' } } }, status: { observedGeneration: cluster.generation, replicas: n, updatedReplicas: n * cluster.updated, readyReplicas: n, availableReplicas: n } }
    const pods = ['NAME    READY   STATUS             RESTARTS   AGE', ...cluster.pods.map(p => `${p.name.padEnd(8)}${p.ready.padEnd(8)}${p.status.padEnd(19)}${String(p.restarts).padEnd(11)}5h`)].join('\n')
    return { ok: true, out: cmd.includes('json') ? JSON.stringify(web) : cmd.includes('pods') ? `${pods}\n` : '', err: '', code: undefined }
  }
  const start = (): Streaming => {
    const exited = new Promise<number>(resolve => ends.push(() => resolve(0)))
    return { proc: Object.assign(new EventEmitter(), { kill: () => true, stdout: null }), exited, ended: exited.then(() => {}), code: () => null, done: () => false } as unknown as Streaming
  }
  const s = new Stream(parsePlace(`${STORE}/web`), { run, start, now: () => clock, log: logger('logs'), kubeconfig: () => '', contexts: () => [], timing: TIMING } as never, () => null)
  t.after(() => s.close())
  const settle = async () => {
    for (let i = 0; i < 10; i++) await new Promise(setImmediate)
  }
  const pass = async (seconds: number): Promise<number> => {
    const before = gets.length
    for (let i = 0; i < seconds; i++) {
      clock += SECOND
      t.mock.timers.tick(SECOND)
      await settle()
    }
    return gets.length - before
  }
  const quieten = async () => {
    await pass(120)
    assert.equal(await pass(60), 4, 'a quiet service is looked at every 30 seconds')
  }
  return { s, cluster, pod, pass, quieten, settle, end: () => ends.at(-1)?.(), texts: () => s.lines.map(l => l.text), streams: () => ends.length }
}

test('a service where nothing happens is looked at every 30 seconds after a minute, not every 10', async t => {
  const w = kubeWorld(t)
  await w.settle()
  assert.equal(await w.pass(60), 12)
  assert.equal(await w.pass(600), 40, 'two kubectl gets a look, where every 10 seconds makes 120 in ten minutes')
})

test('a new pod, a restart or a rollout in a quiet service shows within 30 seconds, and it is looked at every 10 again', async t => {
  const w = kubeWorld(t)
  await w.settle()
  const moves: [string, () => void, RegExp | null][] = [
    ['a pod', () => void w.cluster.pods.push(w.pod('web-b')), /web-b|b was added/],
    ['a restart', () => void (w.cluster.pods[0].restarts = 1), /a restarted/],
    ['a new version', () => void w.cluster.generation++, null],
  ]
  for (const [what, move, said] of moves) {
    await w.quieten()
    move()
    await w.pass(31)
    if (said) assert.ok(w.texts().some(x => said.test(x)), what)
    assert.ok((await w.pass(30)) >= 6, what)
  }
})

test('a pod in trouble, a rollout under way and a cluster that is away keep the looks at every 10 seconds', async t => {
  const w = kubeWorld(t)
  await w.settle()
  await w.quieten()
  w.cluster.pods[0] = { ...w.cluster.pods[0], ready: '0/1', status: 'CrashLoopBackOff' }
  await w.pass(180)
  assert.equal(await w.pass(60), 12)
  w.cluster.pods[0] = w.pod('web-a')
  await w.quieten()
  w.cluster.updated = 0
  await w.pass(180)
  assert.equal(await w.pass(60), 12)
  w.cluster.updated = 1
  await w.quieten()
  w.cluster.isDown = true
  await w.pass(60)
  assert.ok(w.s.problem)
  w.cluster.isDown = false
  await w.pass(40)
  assert.equal(w.s.problem, null)
  assert.ok((await w.pass(30)) >= 6)
})

test('a log stream that ends in a quiet service leads to a look within seconds', async t => {
  const w = kubeWorld(t)
  await w.settle()
  await w.quieten()
  const before = w.streams()
  w.end()
  await w.settle()
  assert.equal(await w.pass(3), 2)
  assert.equal(w.streams(), before + 1)
  assert.ok((await w.pass(30)) >= 6)
})

test('a dead stream that was replaced does not take its replacement with it when its last reader leaves', t => {
  t.mock.timers.enable({ apis: ['setTimeout'] })
  const run = async (cmd: readonly string[]) =>
    cmd[1] === 'ps'
      ? { ok: true, out: `${[ID, 'proj-api-1', 'running', 'Up 2 hours', 'api:1', 'proj', 'api', '/srv', '1'].join('\t')}\n`, err: '', code: undefined }
      : { ok: true, out: `${ID}|running|2026-12-16T10:00:00Z|0|false|0\n`, err: '', code: undefined }
  const start = (): Streaming => ({ proc: Object.assign(new EventEmitter(), { kill: () => true, stdout: null }), exited: new Promise(() => {}), ended: new Promise(() => {}), code: () => null, done: () => false }) as unknown as Streaming
  const hub = logHub({ run, start, now: Date.now, log: logger('logs'), kubeconfig: () => '', contexts: () => [], timing: { ...TIMING, poll: 60_000, linger: 30 } } as never, () => null)
  const place = parsePlace('local/proj/api')
  try {
    const a = hub.open(place, () => {})
    a.stream.isDead = true
    const b = hub.open(place, () => {})
    a.close()
    t.mock.timers.tick(30)
    assert.equal(hub.streamOf(place), b.stream)
  } finally {
    hub.close()
  }
})

test('after the clock was set back, a container that restarts is read on from then, not from its last line', async () => {
  const cmds: (readonly string[])[] = []
  const says: ((line: string) => void)[] = []
  const at = { now: Date.UTC(2026, 11, 16, 14), started: Date.UTC(2026, 11, 16, 10) }
  const run = async (cmd: readonly string[]) =>
    cmd[1] === 'ps'
      ? { ok: true, out: `${[ID, 'proj-api-1', 'running', 'Up 2 hours', 'api:1', 'proj', 'api', '/srv', '1'].join('\t')}\n`, err: '', code: undefined }
      : { ok: true, out: `${ID}|running|${new Date(at.started).toISOString()}|0|false|0\n`, err: '', code: undefined }
  const ends: (() => void)[] = []
  const start = (cmd: readonly string[], onLine: (line: string) => void): Streaming => {
    cmds.push(cmd)
    says.push(onLine)
    const exited = new Promise<number>(resolve => ends.push(() => resolve(0)))
    return { proc: Object.assign(new EventEmitter(), { kill: () => true, stdout: null }), exited, ended: exited.then(() => {}), code: () => null, done: () => false } as unknown as Streaming
  }
  const until = async (isSo: () => boolean) => {
    for (const end = Date.now() + 5000; !isSo() && Date.now() < end; ) await sleep(5)
    assert.ok(isSo())
  }
  const timing = { ...TIMING, poll: 20, settle: 20, settleMost: 100, flush: 10 }
  const s = new Stream(parsePlace('local/proj/api'), { run, start, now: () => at.now, log: logger('logs'), kubeconfig: () => '', contexts: () => [], timing } as never, () => null)
  const texts = () => s.lines.filter(l => l.kind === 'line').map(l => l.text)
  try {
    await until(() => says.length === 1)
    says[0]?.(`${stamp(at.now)} before`)
    await until(() => texts().length === 1)
    at.now -= 2 * 3_600_000
    at.started = at.now
    ends[0]?.()
    await until(() => says.length === 2)
    const since = Date.parse(cmds[1]?.[cmds[1].indexOf('--since') + 1] ?? '')
    assert.ok(since <= at.now && since > at.now - 3_600_000, 'docker leaves out every line before --since')
    at.now += 1000
    says[1]?.(`${stamp(at.now)} after`)
    await until(() => texts().length === 2)
    assert.deepEqual(texts(), ['before', 'after'])
  } finally {
    s.close()
  }
})
