import assert from 'node:assert/strict'
import { existsSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { type TestContext, test } from 'node:test'

import { bin } from '../../core/paths.ts'
import type { TimedProc } from '../../core/procfs.ts'
import { Group, groupsOf, ticksSince, usageRecorder } from './usage.ts'

type Roots = Parameters<typeof groupsOf>[1]
type FakeAgent = Roots['agents'][number]

const proc = (pid: number, ppid: number, cmdline: string, own = 0, reaped = 0): TimedProc => ({ pid, ppid, pgid: pid, start: 1, cmdline, own, reaped })
const agent = (pid: number, o: Partial<FakeAgent> = {}): FakeAgent => ({ pid, state: 'idle', monitors: [], watcher: false, draftWriter: false, prompt: 'Fix it', since: 0, role: 'worker', ...o })

const PROCS = [
  proc(1, 0, '/sbin/init'),
  proc(10, 1, 'node /app/backend/daemon/dominusd.ts'),
  proc(11, 10, 'git status'),
  proc(20, 1, '/app/electron /app/desktop'),
  proc(21, 20, '/app/electron --type=renderer'),
  proc(30, 1, 'tmux -L jobs new-session'),
  proc(40, 30, 'claude --session-id a'),
  proc(41, 40, 'npm exec @playwright/mcp@latest'),
  proc(42, 41, 'sh -c playwright-mcp'),
  proc(43, 42, 'chromium --headless'),
  proc(44, 40, 'zsh -c grep mcp notes'),
  proc(45, 44, 'grep mcp notes'),
  proc(50, 30, 'claude --session-id b'),
  proc(51, 50, 'zsh -c node /app/backend/services/monitors/watchers/watch.ts https://x/pull/1'),
  proc(52, 51, 'node /app/backend/services/monitors/watchers/watch.ts https://x/pull/1'),
  proc(60, 30, 'claude --session-id c'),
  proc(70, 1, 'firefox'),
]
const watcherPaths = ['dominus-watch-pr', 'dominus-watch-logs'].map(name => /DOMINUS_BACKEND(\/services\S+\.ts)/.exec(readFileSync(bin(name), 'utf8'))?.[1] ?? name)
const ROOTS: Roots = {
  daemon: 10,
  isApp: c => c === '/app/electron /app/desktop',
  sockets: ['jobs'],
  agents: [agent(40, { state: 'working' }), agent(50, { watcher: true }), agent(60)],
}

test('what the watcher commands run counts as a watcher, wherever its file is', () => {
  const run = watcherPaths.map((path, i) => proc(52 + i, 50, `node /app/backend${path} x`))
  const groups = groupsOf([proc(30, 1, 'tmux -L jobs new-session'), proc(50, 30, 'claude --session-id b'), ...run], ROOTS)
  assert.deepEqual(run.map(p => groups.get(p.pid)), [Group.Watchers, Group.Watchers])
})

test('each process counts for the nearest part of Dominus above it, and nothing else counts', () => {
  assert.deepEqual(Object.fromEntries(groupsOf(PROCS, ROOTS)), {
    10: Group.Daemon,
    11: Group.Daemon,
    20: Group.App,
    21: Group.App,
    30: Group.Terminals,
    40: Group.Workers,
    41: Group.Helpers,
    42: Group.Helpers,
    43: Group.Helpers,
    44: Group.Commands,
    45: Group.Commands,
    50: Group.Monitors,
    51: Group.Commands,
    52: Group.Watchers,
    60: Group.Idle,
  })
})

const since = (now: TimedProc[], before: TimedProc[]) => [...ticksSince(now, before)].map(([pid, t]) => [pid, t.own, t.reaped])

test('CPU counts once: what a child used before it ended isn’t counted again when a process above it takes over its time', () => {
  const before = [proc(1, 0, 'agent', 100, 20), proc(2, 1, 'sh', 5), proc(3, 2, 'node', 250)]
  assert.deepEqual(since([proc(1, 0, 'agent', 103, 20 + 5 + 300)], before), [[1, 3, 50]], 'both went, and node used 50 more')
  assert.deepEqual(since([proc(1, 0, 'agent', 100, 20), proc(2, 1, 'sh', 5, 300)], before), [[1, 0, 0], [2, 0, 50]], 'only node went')
  assert.deepEqual(since([...before, proc(4, 1, 'new', 7)], before), [[1, 0, 0], [2, 0, 0], [3, 0, 0], [4, 7, 0]])
  assert.deepEqual(since([{ ...proc(1, 0, 'another with the same id', 4), start: 9 }], before), [[1, 4, 0]])
  assert.deepEqual(since([proc(1, 0, 'agent', 100, 20)], before), [[1, 0, 0]], 'never below zero')
})

const quiet = { debug: () => {}, info: () => {} }
const DAY = 24 * 3600_000

function recorder(t: TestContext) {
  const root = mkdtempSync(join(tmpdir(), 'usage-'))
  t.after(() => rmSync(root, { recursive: true, force: true }))
  const dir = join(root, 'usage')
  const world = { at: Date.parse('2026-12-01T10:00:00Z'), awake: 0, procs: PROCS }
  const { record } = usageRecorder({
    dir,
    roots: () => ROOTS,
    processes: () => world.procs,
    memoryOf: async pid => (pid === 43 ? null : { kb: 2048, swapKb: 1024 }),
    now: () => world.at,
    awakeMs: () => world.awake,
    log: quiet,
  })
  return { dir, world, record }
}

test('a recording holds each part’s processes, memory and CPU, and no names, paths or prompts', async t => {
  const { dir, world, record } = recorder(t)
  assert.equal(await record(), null, 'the first look only sets where CPU counts from')
  assert.equal(existsSync(dir), false)
  world.at += 300_000
  world.awake += 300_000
  world.procs = PROCS.map(p => ({ ...p, own: 150, reaped: p.pid === 40 ? 20_000 : 0 }))
  await record()
  const text = readFileSync(join(dir, '2026-12-01.jsonl'), 'utf8')
  const { use, ...rest } = JSON.parse(text)
  assert.deepEqual(rest, { at: '2026-12-01T10:05:00.000Z', seconds: 300, agents: { workers: 1, monitors: 1, idle: 1 } })
  assert.deepEqual(use.workers, { processes: 1, memoryMB: 2, swapMB: 1, cpuS: 1.5 })
  assert.deepEqual(use.helpers, { processes: 3, memoryMB: 4, swapMB: 2, cpuS: 4.5 })
  assert.equal(use.commands.cpuS, 204.5, 'a command that came and went counts as a command, not as its agent')
  assert.doesNotMatch(text, /claude|pull|Fix it|\/app/)
})

test('a clock set back an hour doesn’t change how long a recording covers', async t => {
  const { world, record } = recorder(t)
  await record()
  world.at -= 3600_000
  world.awake += 300_000
  assert.equal((await record())?.seconds, 300)
})

test('recordings older than 30 days go, and other files stay', async t => {
  const { dir, world, record } = recorder(t)
  await record()
  world.at += 300_000
  await record()
  writeFileSync(join(dir, 'notes.txt'), 'mine')
  world.at += 31 * DAY
  await record()
  assert.deepEqual(readdirSync(dir).sort(), ['2027-01-01.jsonl', 'notes.txt'])
})
