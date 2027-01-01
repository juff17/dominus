import assert from 'node:assert/strict'
import { test } from 'node:test'
import type { Level } from './log.ts'
import type { RunResult } from './proc.ts'
import { tmuxOf } from './tmux.ts'

type Logged = { level: Level; message: string; [field: string]: unknown }
type Result = Omit<RunResult, 'exit'>

function world(results: Result[], level: Level = 'debug') {
  const ran: string[][] = []
  const logs: Logged[] = []
  let t = 0
  const LEVELS: Record<Level, number> = { debug: 10, info: 20, warn: 30, error: 40 }
  const at = (l: Level) => (message: string, fields?: object) => {
    logs.push({ level: l, message, ...fields })
  }
  const log = { enabled: (l: Level) => LEVELS[l] >= LEVELS[level], debug: at('debug'), warn: at('warn') }
  const run = async (cmd: string[]): Promise<RunResult> => (ran.push(cmd), (results.shift() ?? { ok: true, out: '', err: '' }) as RunResult)
  const tmux = tmuxOf({ log, socket: 'tabs-test', run, now: () => t })
  return { tmux, ran, logs, tick: (ms: number) => (t += ms) }
}

test('the tab server is reached by its socket', async () => {
  const w = world([])
  await w.tmux.tabs('send-keys', '-t', '%1', 'Enter')
  assert.deepEqual(w.ran, [['tmux', '-L', 'tabs-test', 'send-keys', '-t', '%1', 'Enter']])
  assert.deepEqual(w.logs, [])
})

test('a failure is returned as it was, and logged at warn once a minute', async () => {
  const fail = () => ({ ok: false, out: '', err: "can't find pane" })
  const w = world([fail(), fail(), fail()])
  assert.deepEqual(await w.tmux.tabs('kill-pane', '-t', '%9'), fail())
  await w.tmux.tabs('kill-pane', '-t', '%9')
  w.tick(60_000)
  await w.tmux.tabs('kill-pane', '-t', '%9')
  assert.deepEqual(w.logs, [
    { level: 'warn', message: 'tmux failed', cmd: ['tmux', '-L', 'tabs-test', 'kill-pane', '-t', '%9'], err: "can't find pane" },
    { level: 'warn', message: 'tmux failed', cmd: ['tmux', '-L', 'tabs-test', 'kill-pane', '-t', '%9'], err: "can't find pane" },
  ])
})

test('a server that isn\'t running is only debug: the desktop app alone has none', async () => {
  const gone = (err: string) => ({ ok: false, out: '', err })
  const w = world([gone('no server running on /tmp/tmux-1000/tabs'), gone('error connecting to /tmp/tmux-1000/tabs (No such file or directory)')])
  await w.tmux.tabs('list-panes', '-a')
  await w.tmux.tabs('list-windows', '-a')
  assert.deepEqual(w.logs.map(l => l.level), ['debug', 'debug'])
})

test('a probe that fails logs at debug only, and only when debug is on', async () => {
  const fail = () => ({ ok: false, out: '', err: 'no session' })
  const on = world([fail()])
  await on.tmux.probeTabs('list-windows', '-t', '=term-5')
  assert.deepEqual(on.logs.map(l => l.level), ['debug'])
  const off = world([fail()], 'info')
  await off.tmux.probeTabs('list-windows', '-t', '=term-5')
  assert.deepEqual(off.logs, [])
})

test('a session that meets the last server on its way out is started again, and nothing else is', async () => {
  const left = () => ({ ok: false, out: '', err: 'server exited unexpectedly' })
  const w = world([left(), left()])
  assert.equal((await w.tmux.tabs('-f', '/dev/null', 'new-session', '-d', '-s', 'chat-1')).ok, true)
  assert.equal(w.ran.length, 3)
  assert.deepEqual(w.logs, [])
  const other = world([left()])
  assert.deepEqual(await other.tmux.tabs('kill-session', '-t', '=chat-1'), left())
  assert.equal(other.ran.length, 1)
  const gone = world(Array.from({ length: 9 }, left))
  assert.deepEqual(await gone.tmux.tabs('new-session', '-d'), left())
  assert.equal(gone.ran.length, 5)
})
