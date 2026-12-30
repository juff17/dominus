import assert from 'node:assert/strict'
import { test } from 'node:test'

import { monitorsOf } from '../../agents/board.ts'
import { type Agent, classify } from '../../agents/classify.ts'
import { emptyTranscript } from '../../agents/transcript.ts'
import type { Proc } from '../../core/procfs.ts'
import { type StopMonitorWorld, stopMonitor, stopMonitorCheck } from './stop.ts'
import { pullUrl } from '../../../tests/fixtures/names.ts'

const COMMAND = `dominus-watch-pr ${pullUrl(7)}`
const watching = (state = 'watching'): Agent =>
  ({ id: 's1', title: 'Fix login', pid: 40, state: 'idle', monitors: [{ key: 'k1', task: 't1', description: 'PR 7', kind: 'monitor', command: COMMAND, state, busy: false, event: null, startedAt: 1, ended: null, history: [] }] }) as unknown as Agent
const proc: Proc = { pid: 41, ppid: 40, pgid: 41, start: 1, cmdline: `/bin/bash -c ${COMMAND}` }

function world(over: Partial<StopMonitorWorld> = {}) {
  const killed: [number, string][] = []
  const marked: string[] = []
  const w: StopMonitorWorld = {
    agents: () => [watching()],
    processes: () => [{ ...proc, pid: 99, ppid: 1 }, proc],
    kill: (pid, signal) => void killed.push([pid, signal]),
    markStopped: (session, task) => void marked.push(`${session} ${task}`),
    close: async () => assert.fail('its session stays'),
    log: { debug: () => {}, info: () => {}, warn: () => {}, error: () => {} },
    ...over,
  }
  return { w, killed, marked }
}
const monitor = (a = watching()) => {
  const [m] = monitorsOf([a])
  assert.ok(m)
  return m
}

test('stopping a monitor signals its own process group and marks it stopped', async () => {
  const { w, killed, marked } = world()
  const r = await stopMonitor(monitor(), w)
  assert.deepEqual([r.isOk, r.message], [true, 'Stopped PR 7; Fix login keeps running'])
  assert.deepEqual([killed, marked], [[[-41, 'SIGTERM']], ['s1 t1']])
})

test('one that ended since it was shown is left alone', async () => {
  const { w, killed } = world({ agents: () => [watching('ended')] })
  assert.equal((await stopMonitor(monitor(), w)).code, 'ended')
  assert.deepEqual(killed, [])
  assert.ok('refuse' in stopMonitorCheck(monitor(watching('ended'))))
})

test('a monitor that could not be stopped is not marked stopped, and says why', async () => {
  const denied = world({ kill: () => { throw Object.assign(new Error('denied'), { code: 'EPERM' }) } })
  const r = await stopMonitor(monitor(), denied.w)
  assert.deepEqual([r.isOk, r.message, denied.marked], [false, 'Couldn’t stop PR 7: EPERM', []])
  const unread = world({ processes: () => { throw new Error('no /proc') } })
  assert.deepEqual([(await stopMonitor(monitor(), unread.w)).isOk, unread.killed, unread.marked], [false, [], []])
})

const agy = (jobId?: string, stopped?: Set<string>): Agent =>
  classify({ session: { sessionId: 's1', pid: 40, cwd: '/p/app', kind: 'bg', status: 'idle', startedAt: 1, coder: 'antigravity', ...(jobId ? { jobId } : {}) }, t: emptyTranscript(), launched: `/dominus:pr-babysit ${pullUrl(7)}`, stopped, now: 2 })

test('an Antigravity monitor is its whole session, so stopping it closes that and its row goes', async () => {
  const closed: string[] = []
  const a = agy('job1')
  const { w, killed, marked } = world({ agents: () => [a], close: async x => (closed.push(x.id), { isOk: true, tone: 'ok', message: 'Stopped' }) })
  assert.equal((await stopMonitor(monitor(a), w)).isOk, true)
  assert.deepEqual([closed, killed, marked], [['s1'], [], ['s1 watcher']])
  assert.deepEqual(agy('job1', new Set(['watcher'])).monitors, [])
})

test('an Antigravity monitor that can’t be closed, or runs in the user’s own terminal, stays and says so', async () => {
  const a = agy('job1')
  const failing = world({ agents: () => [a], close: async () => ({ isOk: false, tone: 'bad', message: 'Couldn’t close it' }) })
  assert.deepEqual([(await stopMonitor(monitor(a), failing.w)).message, failing.marked], ['Couldn’t close it', []])
  const own = agy()
  const outside = world({ agents: () => [own] })
  const r = await stopMonitor(monitor(own), outside.w)
  assert.deepEqual([r.isOk, outside.marked], [false, []])
  assert.match(r.message, /Close it there/)
})
