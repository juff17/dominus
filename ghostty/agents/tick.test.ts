// Safety: everything is the sandbox's: the Claude folder, the runtime
// folder, the settings file and the log folder. tmux is never run: `runner`
// is a fake that answers from a pane list held here. The sessions' pids are
// this test runner's, which is how the fixture keeps them live.
//   node --test ghostty/agents/tick.test.ts
import assert from 'node:assert/strict'
import { chmodSync, existsSync, mkdirSync, readdirSync, utimesSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { after, test } from 'node:test'

import type { Runner } from '../core/proc.ts'
import type { AgentdState } from './tick.ts'

// tests/ is plain JS: its helpers are typed here by what this test uses.
type Box = { root: string; claude: string; env: Record<string, string>; cleanup(): void }
type World = { runner: number; panePid: number; pane: string; deadPid: number; monitorCmd: string; goneCmd: string }
const fromTests = (path: string) => new URL(`../../tests/${path}`, import.meta.url).href
const { sandbox }: { sandbox(name: string): Box } = await import(fromTests('harness.mjs'))
const { claudeWorld }: { claudeWorld(box: Box, base: number, world: World): unknown } = await import(fromTests('fixtures/hub/claude.mjs'))

const box = sandbox('tick')
after(() => box.cleanup())
process.env.AGENT_HUB_SETTINGS = box.env.AGENT_HUB_SETTINGS
process.env.AGENT_HUB_LOG_DIR ??= join(box.root, 'logs')
const { createAgentd } = await import('./tick.ts')
const { PANE_FORMAT } = await import('./panes.ts')
const { lanes } = await import('./board.ts')

const BASE = Date.UTC(2026, 10, 10, 12, 0, 0)
const MONITOR = `node -e watching-${process.pid}`
claudeWorld(box, BASE, {
  runner: process.pid,
  panePid: process.pid,
  pane: 'ghostty-1:@1.%1',
  deadPid: 0x7ffffffe,
  monitorCmd: MONITOR,
  goneCmd: `python3 -u /s/watch_logs.py gone-${process.pid}`,
})

// The tab server: ghostty-1's one tab (@1, Claude's pane %1, looked at) and
// hubtabs-1 with a tab of its own (@9). `set -w @agent` calls change the
// marks it lists, as tmux's would. With `linkedAfter`, @1 shows in hubtabs-1
// from that many tab-server pane lists on, as an earlier version linked it.
// The layout server lists nothing: no hub in front. With `failLists`, that
// many of the tab server's first pane lists fail. `jobsHeld` holds the
// answer to `claude agents --json` until it settles.
type Fake = { fail?: boolean; failLists?: number; linkedAfter?: number; dismissed?: string[]; jobs?: unknown[] | null; jobsHeld?: Promise<void>; readOnly?: boolean }

function fakeTmux({ fail = false, failLists = 0, linkedAfter = Number.POSITIVE_INFINITY }: Fake = {}) {
  const calls: string[][] = []
  let lists = 0
  let failed = 0
  // window -> option -> value
  const options = new Map<string, Map<string, string>>()
  const option = (win: string, name: string) => options.get(win)?.get(name) ?? ''
  const answer = (out: string) => ({ ok: true, out, err: '', exit: 0 })
  const runner: Runner = async ([cmd, ...args]) => {
    calls.push([cmd, ...args])
    if (fail) return { ok: false, out: '', err: 'no server running', exit: 1 }
    const sub = args[2]
    if (sub === 'list-panes' && args[1] === 'layout-sock') return answer('')
    if (sub === 'list-panes' && failed < failLists) {
      failed++
      return { ok: false, out: '', err: 'no server running', exit: 1 }
    }
    if (sub === 'list-panes') {
      assert.equal(args.at(-1), PANE_FORMAT)
      const row = (pane: string, session: string, win: string, index = '0') =>
        [pane, session, win, index, '1', '1', `${option(win, '@agent')} ${option(win, '@agent_fg')}`, String(process.pid)].join('\t')
      const linked = lists++ >= linkedAfter ? `${row('%1', 'hubtabs-1', '@1', '1')}\n` : ''
      return answer(`${row('%1', 'ghostty-1', '@1')}\n${row('%9', 'hubtabs-1', '@9')}\n${linked}`)
    }
    for (let i = 2; i < args.length; i++) {
      if (args[i] !== 'set') continue
      const [flag, , win, name, value] = args.slice(i + 1)
      const set = options.get(win) ?? new Map<string, string>()
      options.set(win, set)
      if (flag === '-w') set.set(name, value)
      else set.delete(name)
    }
    return answer('')
  }
  return { runner, calls, tmuxCalls: () => calls.filter(c => c[3] !== 'list-panes') }
}

function agentd(opts: Fake = {}) {
  const run = join(box.root, `run-${Math.random().toString(36).slice(2)}`)
  for (const d of ['reviewed', 'stopped', 'clients']) mkdirSync(join(run, d), { recursive: true })
  const tmux = fakeTmux(opts)
  let clock = BASE
  const procs: string[] = []
  // claude is never run either: `claude agents --json` answers from `jobs`,
  // and a restart is only recorded.
  const jobs = { list: opts.jobs === undefined ? [] : opts.jobs, asked: 0 }
  const restarted: string[] = []
  const states: AgentdState[] = []
  const steps: number[] = []
  const d = createAgentd({
    listJobs: async () => {
      await opts.jobsHeld
      jobs.asked++
      return jobs.list === null ? null : JSON.stringify(jobs.list)
    },
    restart: async id => {
      restarted.push(id)
      return { ok: true, err: '' }
    },
    runner: tmux.runner,
    now: () => clock,
    claudeDir: box.claude,
    run,
    state: run,
    tabsSocket: 'tabs-sock',
    layoutSocket: 'layout-sock',
    scanProcs: () => procs.slice(),
    dismiss: async p => {
      opts.dismissed?.push(p.id)
      return { ok: true, message: 'Dismissed' }
    },
    readOnly: opts.readOnly,
    onState: s => states.push(s),
    onStep: at => steps.push(at),
  })
  return { d, run, tmux, procs, jobs, restarted, states, steps, tick: (ms: number) => (clock += ms) }
}

const IDS = ['ask', 'bgjob', 'busy', 'done', 'monfail', 'monwatch', 'orphanpark', 'seen', 'subperm', 'tabperm']

test('tick classifies every live session, on the sockets it was given', async () => {
  const { d, tmux } = agentd()
  const agents = await d.tick()
  assert.deepEqual(agents.map(a => a.id).sort(), IDS)
  const by = Object.fromEntries(agents.map(a => [a.id, a]))
  assert.deepEqual([by.tabperm.state, by.tabperm.need, by.tabperm.kind, by.tabperm.pane?.window], ['needs', 'permission', 'tab', '@1'])
  assert.deepEqual([by.subperm.need, by.subperm.via], ['permission', 'Run the tests'])
  assert.deepEqual(
    tmux.calls.map(c => c.slice(0, 4)),
    [
      ['tmux', '-L', 'tabs-sock', 'list-panes'],
      ['tmux', '-L', 'layout-sock', 'list-panes'],
    ],
  )
})

test('a transcript that can\u2019t be opened leaves its session as it was read, and the others classified', async t => {
  const projects = join(box.claude, 'projects')
  const busy = readdirSync(projects, { recursive: true, encoding: 'utf8' }).find(f => f.endsWith('busy.jsonl'))
  assert.ok(busy)
  const path = join(projects, busy)
  chmodSync(path, 0o000)
  t.after(() => chmodSync(path, 0o644))
  const { d } = agentd()
  const agents = await d.tick()
  assert.deepEqual(agents.map(a => a.id).sort(), IDS)
})

test("a tick drops a babysit proposal once its session has been gone a minute, and keeps a live session's", async () => {
  const dismissed: string[] = []
  const { d, run, tick } = agentd({ dismissed })
  mkdirSync(join(run, 'approvals'))
  const script = join(run, 'approval.py')
  writeFileSync(script, '')
  for (const [id, session] of [
    ['p-gone', 'ended-session'],
    ['p-live', 'tabperm'],
  ])
    writeFileSync(join(run, 'approvals', `${id}.json`), JSON.stringify({ id, kind: 'retry', status: 'pending', claude_session: session, script }))
  await d.tick()
  // No sweep until the stopped jobs were listed once: an empty list before
  // that is unknown.
  await d.jobsListed()
  assert.deepEqual(dismissed, [])
  await d.tick()
  tick(61_000)
  await d.tick()
  // The sweep isn't waited for; the fake answers at once.
  await new Promise(resolve => setImmediate(resolve))
  assert.deepEqual(dismissed, ['p-gone'])
})

test('a tab you are looking at marks its session reviewed', async () => {
  const { d, run } = agentd()
  await d.tick()
  // Only tabperm has a pane.
  assert.deepEqual(readdirSync(join(run, 'reviewed')), ['tabperm'])
})

test('a read-only tick, as --once runs, marks nothing reviewed and restarts nothing', async () => {
  setRestart(true)
  const { d, run, restarted } = agentd({ jobs: JOBS, readOnly: true })
  const agents = await listedTick(d)
  assert.deepEqual(readdirSync(join(run, 'reviewed')), [])
  assert.ok(agents.some(a => a.stopped))
  assert.deepEqual(restarted, [])
  assert.equal(existsSync(join(run, 'restarted')), false)
  setRestart(false)
})

test('workspace tabs an earlier version linked into the hub are looked for only on the first step', async () => {
  const { d, tmux } = agentd()
  await d.step()
  const lists = () => tmux.calls.filter(c => c[2] === 'tabs-sock' && c[3] === 'list-panes').length
  const first = lists()
  await d.step()
  assert.equal(lists() - first, 1, 'the second step lists the panes once, for the tick alone')
})

test('a tick reads only the live sessions’ review marks, and prunes a mark a day after its session was seen gone', async () => {
  const { d, run, tick } = agentd()
  const dir = join(run, 'reviewed')
  const old = (BASE - 2 * 86400000) / 1000
  for (const id of ['gone1', 'gone2', 'done']) {
    writeFileSync(join(dir, id), '')
    utimesSync(join(dir, id), old, old)
  }
  await d.tick()
  // Nothing goes before the background jobs are known: a stopped one's
  // session keeps its marks.
  await d.jobsListed()
  const first = await d.tick()
  // Looked at two days ago, but only seen gone now: kept for a day.
  assert.deepEqual(readdirSync(dir).sort(), ['done', 'gone1', 'gone2', 'tabperm'])
  // done's mark, two days old, is older than its turn: still Done.
  assert.equal(first.find(a => a.id === 'done')!.state, 'done')
  tick(86_400_000 - 60_000)
  await d.tick()
  assert.ok(readdirSync(dir).includes('gone1'), 'not yet a day gone')
  tick(10 * 60_000)
  await d.tick()
  assert.deepEqual(readdirSync(dir).sort(), ['done', 'tabperm'])
})

test('monitors: unknown until the first process scan, then stale when their command is gone', async () => {
  const { d, procs, tick } = agentd()
  procs.push(`${MONITOR}`)
  const first = (await d.tick()).find(a => a.id === 'monwatch')!.monitors.map(m => [m.task, m.state])
  // The scan comes after the first tick's classifying, as it always has.
  assert.deepEqual(first, [
    ['t1', 'watching'],
    ['t2', 'watching'],
    ['t3', 'ended'],
  ])
  tick(1000)
  const second = (await d.tick()).find(a => a.id === 'monwatch')!.monitors.map(m => [m.task, m.state])
  assert.deepEqual(second, [
    ['t1', 'watching'],
    ['t2', 'stale'],
    ['t3', 'ended'],
  ])
})

test('a monitor that started after the last process scan is unknown to it, not gone', async () => {
  const { d, tick } = agentd()
  // An hour-old scan with neither monitor's command in it.
  tick(-3600_000)
  d.scanNow()
  tick(3600_000)
  const states = async () => (await d.tick()).find(a => a.id === 'monwatch')!.monitors.map(m => [m.task, m.state])
  assert.deepEqual(await states(), [
    ['t1', 'watching'],
    ['t2', 'watching'],
    ['t3', 'ended'],
  ])
  // That tick scanned again: now the scan is newer than both.
  tick(1000)
  assert.deepEqual(await states(), [
    ['t1', 'stale'],
    ['t2', 'stale'],
    ['t3', 'ended'],
  ])
})

test("step hands on the state and marks the tab, leaving the hub's tabs alone, then only what changed", async () => {
  const { d, tmux, tick, procs, states, steps } = agentd()
  // Scanned first, as --once does, so the monitors don't change on the second tick.
  procs.push(MONITOR)
  d.scanNow()
  await d.step()
  assert.equal(states.length, 1)
  assert.equal(states[0].at, BASE)
  assert.deepEqual(states[0].agents.map(a => a.id).sort(), IDS)
  assert.deepEqual(tmux.tmuxCalls(), [
    ['tmux', '-L', 'tabs-sock', 'set', '-w', '-t', '@1', '@agent', '▲', ';', 'set', '-w', '-t', '@1', '@agent_fg', '#ffa04d'],
  ])
  // Nothing changed: no new state, no tmux but the lists.
  tick(1000)
  tmux.calls.length = 0
  await d.step()
  assert.equal(states.length, 1)
  assert.deepEqual(tmux.tmuxCalls(), [])
  // Each step is told all the same, so dominusd can see the watch is keeping up.
  assert.deepEqual(steps, [BASE, BASE + 1000])
})

test('a workspace tab an earlier version linked into the hub is unlinked, by the pane list taken last', async () => {
  const { d, tmux } = agentd({ linkedAfter: 1 })
  await d.step()
  assert.deepEqual(tmux.tmuxCalls(), [
    ['tmux', '-L', 'tabs-sock', 'set', '-w', '-t', '@1', '@agent', '▲', ';', 'set', '-w', '-t', '@1', '@agent_fg', '#ffa04d'],
    ['tmux', '-L', 'tabs-sock', 'unlink-window', '-t', '=hubtabs-1:1'],
  ])
})

test('a pane list that failed at start is looked at again for linked tabs next step', async () => {
  // The tick's list and the unlink's.
  const { d, tmux } = agentd({ linkedAfter: 0, failLists: 2 })
  await d.step()
  assert.ok(!tmux.tmuxCalls().some(c => c[3] === 'unlink-window'))
  await d.step()
  assert.deepEqual(tmux.tmuxCalls().filter(c => c[3] === 'unlink-window'), [['tmux', '-L', 'tabs-sock', 'unlink-window', '-t', '=hubtabs-1:1']])
  tmux.calls.length = 0
  await d.step()
  assert.ok(!tmux.tmuxCalls().some(c => c[3] === 'unlink-window'), 'looked once it worked')
})

test('clearTabs takes the marks off once agentd stops', async () => {
  const { d, tmux } = agentd()
  await d.step()
  tmux.calls.length = 0
  await d.clearTabs()
  assert.deepEqual(tmux.tmuxCalls(), [['tmux', '-L', 'tabs-sock', 'set', '-wu', '-t', '@1', '@agent', ';', 'set', '-wu', '-t', '@1', '@agent_fg']])
})

test('with tmux failing, a tick still classifies, and no tab is linked or unlinked', async () => {
  const { d, tmux, states } = agentd({ fail: true })
  const agents = await d.step()
  assert.deepEqual(agents.map(a => a.id).sort(), IDS)
  assert.equal(agents.find(a => a.id === 'tabperm')!.pane, null)
  assert.equal(states.length, 1)
  assert.deepEqual(tmux.tmuxCalls(), [])
})

// As `claude agents --json --all` lists them: a background job with no process,
// one still running (bgjob's, live in the fixture), and an interactive session.
const JOBS = [
  { id: 'stop1', sessionId: 'stopped-session', kind: 'background', name: 'nightly fix', cwd: '/p/dominus/.claude/worktrees/fix-it', startedAt: BASE - 3_600_000, state: 'blocked' },
  { id: 'job1', sessionId: 'bgjob', kind: 'background', name: 'nightly', cwd: '/p/dotfiles', startedAt: BASE, pid: process.pid, state: 'working' },
  { id: 'tab1', sessionId: 'tabperm', kind: 'interactive', cwd: '/p/dotfiles', startedAt: BASE, pid: process.pid },
]

// The job list runs beside the ticks, so the tick after it ends shows it.
const listedTick = async (d: ReturnType<typeof agentd>['d']) => {
  await d.tick()
  await d.jobsListed()
  return d.tick()
}

const setRestart = (on: boolean) => writeFileSync(process.env.AGENT_HUB_SETTINGS!, JSON.stringify({ 'hub.restartStopped': on }))

test('a background job with no process shows as a stopped agent in Idle, by its job id', async () => {
  setRestart(false)
  const { d, restarted } = agentd({ jobs: JOBS })
  const agents = await listedTick(d)
  const stopped = agents.filter(a => a.stopped)
  assert.equal(stopped.length, 1)
  const [a] = stopped
  assert.deepEqual(
    [a.id, a.jobId, a.kind, a.state, a.title, a.repo, a.worktree, a.pane, a.since],
    ['stopped-session', 'stop1', 'bg', 'idle', 'nightly fix', 'dominus', 'fix-it', null, BASE - 3_600_000],
  )
  assert.deepEqual(agents.map(a => a.id).sort(), [...IDS, 'stopped-session'].sort())
  assert.deepEqual(restarted, [])
})

test('agentd asks claude for its jobs every five seconds, and keeps the last list when it fails', async () => {
  setRestart(false)
  const { d, jobs, tick } = agentd({ jobs: JOBS })
  await d.tick()
  tick(1000)
  await d.tick()
  assert.equal(jobs.asked, 1)
  jobs.list = null
  tick(5000)
  const agents = await d.tick()
  assert.equal(jobs.asked, 2)
  assert.ok(agents.some(a => a.stopped))
})

test('a stopped job whose session is live again is not listed twice', async () => {
  setRestart(false)
  const { d } = agentd({ jobs: [{ ...JOBS[0], sessionId: 'done' }] })
  const agents = await listedTick(d)
  assert.deepEqual(agents.filter(a => a.id === 'done').map(a => Boolean(a.stopped)), [false])
})

// A session started as a monitor: its transcript begins with the command.
const MONITOR_JOB = { id: 'mon1', sessionId: 'stopped-monitor', kind: 'background', name: 'pipeline ci', cwd: '/p/ci', startedAt: BASE - 3_600_000, state: 'blocked' }
mkdirSync(join(box.claude, 'projects', '-p-ci'), { recursive: true })
writeFileSync(
  join(box.claude, 'projects', '-p-ci', 'stopped-monitor.jsonl'),
  `${JSON.stringify({ type: 'user', timestamp: new Date(BASE).toISOString(), message: { role: 'user', content: '<command-name>/pipeline-watch</command-name>\n<command-args>gh ci@main</command-args>' } })}\n`,
)

// A task started with no --name: Claude Code lists it by its whole prompt,
// and titles it after its first reply.
const UNNAMED_JOB = { id: 'web1', sessionId: 'stopped-unnamed', kind: 'background', name: 'fix the login redirect on the web app', cwd: '/p/web', startedAt: BASE - 3_600_000, state: 'blocked' }
mkdirSync(join(box.claude, 'projects', '-p-web'), { recursive: true })
writeFileSync(
  join(box.claude, 'projects', '-p-web', 'stopped-unnamed.jsonl'),
  [
    { type: 'user', timestamp: new Date(BASE).toISOString(), message: { role: 'user', content: 'fix the login redirect on the web app' } },
    { type: 'assistant', timestamp: new Date(BASE + 1000).toISOString(), message: { role: 'assistant', content: [{ type: 'text', text: 'On it.' }] } },
    { type: 'ai-title', aiTitle: 'Login redirect fix' },
    { type: 'user', timestamp: new Date(BASE + 2000).toISOString(), message: { role: 'user', content: 'and the logout one' } },
  ]
    .map(e => `${JSON.stringify(e)}\n`)
    .join(''),
)

test('a stopped job is named as a live one is: Claude Code’s title, never its prompt as listed, and a given name', async () => {
  setRestart(false)
  const { d } = agentd({ jobs: [...JOBS, UNNAMED_JOB, MONITOR_JOB] })
  const agents = await listedTick(d)
  const unnamed = agents.find(a => a.id === 'stopped-unnamed')
  assert.deepEqual([unnamed?.title, unnamed?.prompt], ['Login redirect fix', 'fix the login redirect on the web app'])
  assert.equal(agents.find(a => a.id === 'stopped-monitor')?.title, 'pipeline ci', 'a name the listing has that is not its prompt')
})

// Just started: listed before its process is up, with no transcript yet,
// and by its whole prompt.
const STARTING_JOB = { id: 'new1', sessionId: 'starting', kind: 'background', name: 'add a dark theme\n\nkeep the accent colour', cwd: '/p/web', startedAt: BASE, state: 'working' }

test('a job just started is not shown stopped until it has had time to come up, and then by its first line', async () => {
  setRestart(true)
  const { d, restarted, tick } = agentd({ jobs: [STARTING_JOB] })
  const early = await listedTick(d)
  assert.equal(early.find(a => a.id === 'starting'), undefined)
  assert.deepEqual(restarted, [])
  setRestart(false)
  tick(30_000)
  const late = await listedTick(d)
  assert.deepEqual(
    late.filter(a => a.id === 'starting').map(a => [a.stopped, a.title]),
    [[true, 'add a dark theme']],
  )
})

test('a stopped monitor session carries its first prompt, so it stays out of Idle', async () => {
  setRestart(false)
  const { d } = agentd({ jobs: [...JOBS, MONITOR_JOB] })
  const agents = await listedTick(d)
  const mon = agents.find(a => a.id === 'stopped-monitor')
  assert.equal(mon?.prompt, '/pipeline-watch gh ci@main')
  assert.deepEqual(
    lanes(agents).idle.filter(a => a.stopped).map(a => a.id),
    ['stopped-session'],
  )
})

test('a job list that lands once agentd is stopping restarts nothing', async () => {
  setRestart(true)
  let answer = () => {}
  const jobsHeld = new Promise<void>(resolve => (answer = resolve))
  const { d, restarted } = agentd({ jobs: JOBS, jobsHeld })
  await d.tick()
  d.stop()
  answer()
  await d.jobsListed()
  assert.deepEqual(restarted, [])
  setRestart(false)
})

test('with Restart stopped agents on, each stopped task agent is restarted once per login, and no monitor', async () => {
  setRestart(true)
  const { d, run, restarted, tick } = agentd({ jobs: [...JOBS, MONITOR_JOB] })
  await d.tick()
  tick(5000)
  await d.tick()
  assert.deepEqual(restarted, ['stop1'])
  assert.ok(existsSync(join(run, 'restarted', 'stop1')))
  setRestart(false)
})

// What a reboot leaves, as --all lists it: a job that died mid-turn (failed),
// one from days ago that did too, one that finished and one you stopped.
// None has a transcript, so each was last active when it started.
const DAY = 24 * 3600_000
const REBOOT_JOBS = [
  { id: 'mid1', sessionId: 'mid-turn', kind: 'background', name: 'rebasing onto main', cwd: '/p/dominus', startedAt: BASE - 3_600_000, state: 'failed' },
  { id: 'old1', sessionId: 'old-failed', kind: 'background', name: 'rail keys', cwd: '/p/dominus', startedAt: BASE - 4 * DAY, state: 'failed' },
  { id: 'fin1', sessionId: 'finished', kind: 'background', name: 'merged', cwd: '/p/dominus', startedAt: BASE - 3_600_000, state: 'done' },
  { id: 'off1', sessionId: 'stopped-by-you', kind: 'background', name: 'closed', cwd: '/p/dominus', startedAt: BASE - 3_600_000, state: 'stopped' },
]

test('a job that died mid-turn shows stopped and is restarted; a finished, a stopped and a days-old failed one are left off', async () => {
  setRestart(true)
  const { d, restarted } = agentd({ jobs: [...JOBS, ...REBOOT_JOBS] })
  const agents = await listedTick(d)
  assert.deepEqual(agents.filter(a => a.stopped).map(a => [a.id, a.jobId, a.title, Boolean(a.failed)]), [
    ['stopped-session', 'stop1', 'nightly fix', false],
    ['mid-turn', 'mid1', 'rebasing onto main', true],
  ])
  assert.deepEqual(restarted, ['stop1', 'mid1'])
  setRestart(false)
})

test('a failed job leaves the board three days after its last write', async () => {
  setRestart(false)
  const { d, tick } = agentd({ jobs: REBOOT_JOBS })
  assert.ok((await listedTick(d)).some(a => a.id === 'mid-turn'))
  tick(3 * DAY)
  assert.ok(!(await listedTick(d)).some(a => a.id === 'mid-turn'))
})

test('two processes on one session make one agent, the one in a tab', async () => {
  const { oneEach } = await import('./tick.ts')
  const a = (id: string, pane: unknown) => ({ id, pane }) as unknown as import('./classify.ts').Agent
  const kept = oneEach([a('s1', null), a('s2', null), a('s1', { pane: '%3' })])
  assert.deepEqual(
    kept.map(x => [x.id, Boolean(x.pane)]),
    [
      ['s2', false],
      ['s1', true],
    ],
  )
})
