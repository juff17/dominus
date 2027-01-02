import assert from 'node:assert/strict'
import { spawn } from 'node:child_process'
import { appendFileSync, chmodSync, existsSync, mkdirSync, readFileSync, readdirSync, rmSync, utimesSync, writeFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { after, test } from 'node:test'

import type { Runner } from '../core/proc.ts'
import type { Agent } from './classify.ts'
import type { Job } from './stopped.ts'
import type { AgentdState } from './tick.ts'
import { PROJECT, pullUrl } from '../../tests/fixtures/names.ts'
import { launchSpec } from '../../tests/fixtures/launch-spec.ts'

type Box = { root: string; claude: string; env: Record<string, string>; cleanup(): void }
type World = { runner: number; panePid: number; pane: string; deadPid: number; monitorCmd: string; goneCmd: string }
const fromTests = (path: string) => new URL(`../../tests/${path}`, import.meta.url).href
const { sandbox }: { sandbox(name: string): Box } = await import(fromTests('harness.mjs'))
const { claudeWorld }: { claudeWorld(box: Box, base: number, world: World): unknown } = await import(fromTests('fixtures/hub/claude.mjs'))

const box = sandbox('tick')
after(() => box.cleanup())
process.env.AGENT_HUB_SETTINGS = box.env.AGENT_HUB_SETTINGS
process.env.AGENT_HUB_LOG_DIR ??= join(box.root, 'logs')
process.env.DOMINUS_ANTIGRAVITY_DIR = join(box.root, 'agy')
const { createAgentd } = await import('./tick.ts')
const { lanes } = await import('./lanes-fixture.test.ts')
const { prBase, saveState } = await import('./watching/shared.ts')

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

type Fake = { fail?: boolean; hasClaude?: boolean; hosted?: () => string; dismissed?: string[]; jobs?: unknown[] | null; jobsHeld?: Promise<void>; readOnly?: boolean; held?: (args: string[]) => Promise<void> | undefined; onJobs?: (jobs: Job[]) => void }

function fakeTmux({ fail = false, hosted = () => '', held }: Fake = {}) {
  const calls: string[][] = []
  const options = new Map<string, Map<string, string>>()
  const option = (win: string, name: string) => options.get(win)?.get(name) ?? ''
  const answer = (out: string) => ({ ok: true, out, err: '', exit: 0 })
  const runner: Runner = async ([cmd, ...args]) => {
    calls.push([cmd, ...args])
    await held?.(args)
    if (fail) return { ok: false, out: '', err: 'no server running', exit: 1 }
    const sub = args[2]
    if (sub === 'list-panes' && args.at(-1)?.startsWith('#{session_name}')) return answer(hosted())
    if (sub === 'list-panes') {
      assert.equal(args.at(-1), '#{pane_id}\t#{session_name}\t#{window_id}\t#{window_index}\t#{window_active}\t#{session_attached}\t#{@agent} #{@agent_fg}\t#{pane_pid}\t#{start_time}')
      const row = (pane: string, session: string, win: string, index = '0') =>
        [pane, session, win, index, '1', '1', `${option(win, '@agent')} ${option(win, '@agent_fg')}`, String(process.pid)].join('\t')
      return answer(`${row('%1', 'ghostty-1', '@1')}\n${row('%9', 'term-x', '@9')}\n`)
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
    isClaudeHere: () => opts.hasClaude !== false,
    restart: async id => {
      restarted.push(id)
      return { ok: true, err: '' }
    },
    runner: tmux.runner,
    now: () => clock,
    claudeDir: box.claude,
    run,
    state: run,
    approvals: join(run, 'approvals'),
    jobsDir: join(run, 'jobs'),
    tabsSocket: 'tabs-sock',
    scanProcs: () => procs.slice(),
    dismiss: async p => {
      opts.dismissed?.push(p.id)
      return { ok: true, message: 'Dismissed' }
    },
    readOnly: opts.readOnly,
    onState: s => states.push(s),
    onStep: at => steps.push(at),
    onJobs: opts.onJobs,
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
    [['tmux', '-L', 'tabs-sock', 'list-panes']],
  )
})

test('a monitor just started stays out of Working before its transcript exists, and shows when it needs you', async t => {
  const file = (dir: string, name: string) => join(box.claude, dir, name)
  const job = file('jobs', 'newmon')
  const path = file('sessions', 'newmon.json')
  const write = (status: string) => writeFileSync(path, JSON.stringify({ sessionId: 'newmon', pid: process.pid, cwd: box.root, kind: 'bg', jobId: 'newmon', status, startedAt: BASE }))
  t.after(() => {
    rmSync(job, { recursive: true, force: true })
    rmSync(path, { force: true })
  })
  write('busy')
  const { d } = agentd()
  const placed = async () => {
    const l = lanes(await d.tick())
    return (['needs', 'working', 'done', 'idle'] as const).filter(lane => l[lane].some(a => a.id === 'newmon'))
  }
  assert.deepEqual(await placed(), ['working'], 'a session with no job record is any agent')
  mkdirSync(job, { recursive: true })
  writeFileSync(join(job, 'state.json'), JSON.stringify({ intent: '/dominus:pr-babysit https://github.com/o/r/actions/runs/1\nUntil: finished' }))
  assert.deepEqual(await placed(), [])
  const agent = (await d.tick()).find(a => a.id === 'newmon')
  assert.deepEqual([agent?.watcher, agent?.prompt], [true, '/dominus:pr-babysit https://github.com/o/r/actions/runs/1'])
  write('waiting')
  assert.deepEqual(await placed(), ['needs'])
  write('busy')
  writeFileSync(join(job, 'state.json'), JSON.stringify({ intent: 'Fix the build' }))
  assert.deepEqual(await placed(), ['working'], 'a task still shows at once')
})

test('a reopened session keeps its old title until its own transcript is written', async t => {
  const { launch } = await import('./launch.ts')
  const job = join(box.claude, 'jobs', 'reopened')
  const session = join(box.claude, 'sessions', 'reopened.json')
  const folder = join(box.claude, 'projects', box.root.replace(/[^a-zA-Z0-9]/g, '-'))
  const line = (e: unknown) => `${JSON.stringify(e)}\n`
  const prompt = (text: string) => line({ type: 'user', timestamp: new Date(BASE).toISOString(), message: { role: 'user', content: text } })
  t.after(() => {
    rmSync(job, { recursive: true, force: true })
    rmSync(session, { force: true })
    rmSync(join(folder, 'oldsess.jsonl'), { force: true })
    rmSync(join(folder, 'reopened.jsonl'), { force: true })
  })
  mkdirSync(job, { recursive: true })
  mkdirSync(folder, { recursive: true })
  const flags = launch(launchSpec({ kind: 'task', cwd: box.root, resume: 'oldsess', label: null })).argv.slice(2)
  writeFileSync(join(job, 'state.json'), JSON.stringify({ intent: '', respawnFlags: flags }))
  writeFileSync(join(folder, 'oldsess.jsonl'), prompt('fix the sprites') + line({ type: 'ai-title', aiTitle: 'Sprite exporter' }))
  writeFileSync(session, JSON.stringify({ sessionId: 'reopened', pid: process.pid, cwd: box.root, kind: 'bg', jobId: 'reopened', status: 'idle', startedAt: BASE }))
  const { d, tick } = agentd()
  const title = async () => (await d.tick()).find(a => a.id === 'reopened')?.title
  assert.equal(await title(), 'Sprite exporter')
  writeFileSync(join(folder, 'reopened.jsonl'), prompt('fix the sprites') + prompt('now open a PR') + line({ type: 'ai-title', aiTitle: 'Sprite exporter PR' }))
  tick(6000)
  assert.equal(await title(), 'Sprite exporter PR', 'its own transcript wins once it exists')
})

test('a claude -p run is no agent, and its proposals stay while it runs', async t => {
  const path = join(box.claude, 'sessions', 'headless.json')
  const write = (more: Record<string, unknown>) => writeFileSync(path, JSON.stringify({ sessionId: 'headless', pid: process.pid, cwd: box.root, kind: 'interactive', status: 'busy', startedAt: BASE, ...more }))
  t.after(() => rmSync(path, { force: true }))
  const dismissed: string[] = []
  const { d, run, tick } = agentd({ dismissed })
  mkdirSync(join(run, 'approvals'))
  writeFileSync(join(run, 'approvals', 'p-headless.json'), JSON.stringify({ id: 'p-headless', kind: 'retry', status: 'pending', claude_session: 'headless' }))
  const isListed = async () => (await d.tick()).some(a => a.id === 'headless')
  write({ entrypoint: 'sdk-cli' })
  assert.equal(await isListed(), false)
  await d.jobsListed()
  tick(11_000)
  await d.tick()
  tick(61_000)
  await d.tick()
  await new Promise(resolve => setImmediate(resolve))
  assert.deepEqual(dismissed, [])
  write({ entrypoint: 'cli' })
  assert.equal(await isListed(), true)
  write({ entrypoint: 'sdk-cli', kind: 'bg', jobId: 'headless' })
  assert.equal(await isListed(), true, 'a background agent always shows')
})

test('a transcript that can\u2019t be opened leaves its session as it was read, and the others classified', { skip: process.getuid?.() === 0 && 'root reads every file' }, async t => {
  const projects = join(box.claude, 'projects')
  const busy = readdirSync(projects, { recursive: true, encoding: 'utf8' }).find(f => f.endsWith('busy.jsonl'))
  assert.ok(busy)
  const path = join(projects, busy)
  const text = readFileSync(path, 'utf8')
  const { d } = agentd()
  const read = (agents: Agent[]) => agents.filter(a => a.id === 'busy').map(a => [a.title, a.prompt, a.cmd])
  const before = read(await d.tick())
  assert.ok(before[0]?.some(Boolean), 'something was read from it')
  t.after(() => {
    chmodSync(path, 0o644)
    writeFileSync(path, text)
  })
  appendFileSync(path, '{}\n')
  chmodSync(path, 0o000)
  const agents = await d.tick()
  assert.deepEqual(agents.map(a => a.id).sort(), IDS)
  assert.deepEqual(read(agents), before)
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
  await d.jobsListed()
  assert.deepEqual(dismissed, [])
  await d.tick()
  tick(61_000)
  await d.tick()
  await new Promise(resolve => setImmediate(resolve))
  assert.deepEqual(dismissed, ['p-gone'])
})

test('a tab you are looking at marks its session reviewed', async () => {
  const { d, run } = agentd()
  await d.tick()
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

test('a tick reads only the live sessions’ review marks, and prunes a mark a day after its session was seen gone', async () => {
  const { d, run, tick } = agentd()
  const dir = join(run, 'reviewed')
  const old = (BASE - 2 * 86400000) / 1000
  for (const id of ['gone1', 'gone2', 'done']) {
    writeFileSync(join(dir, id), '')
    utimesSync(join(dir, id), old, old)
  }
  await d.tick()
  await d.jobsListed()
  const first = await d.tick()
  assert.deepEqual(readdirSync(dir).sort(), ['done', 'gone1', 'gone2', 'tabperm'])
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
  tick(-3600_000)
  d.scanNow()
  tick(3600_000)
  const states = async () => (await d.tick()).find(a => a.id === 'monwatch')!.monitors.map(m => [m.task, m.state])
  assert.deepEqual(await states(), [
    ['t1', 'watching'],
    ['t2', 'watching'],
    ['t3', 'ended'],
  ])
  tick(1000)
  assert.deepEqual(await states(), [
    ['t1', 'stale'],
    ['t2', 'stale'],
    ['t3', 'ended'],
  ])
})

test('a stage that passed shows on its monitor at the next tick, though the agent was never told', async t => {
  const cache = process.env.XDG_CACHE_HOME
  process.env.XDG_CACHE_HOME = join(box.root, 'cache')
  const session = join(box.claude, 'sessions', 'quiet.json')
  const transcript = join(box.claude, 'projects', box.root.replace(/[^a-zA-Z0-9]/g, '-'), 'quiet.jsonl')
  t.after(() => {
    if (cache === undefined) delete process.env.XDG_CACHE_HOME
    else process.env.XDG_CACHE_HOME = cache
    for (const path of [session, transcript]) rmSync(path, { force: true })
  })
  writeFileSync(session, JSON.stringify({ sessionId: 'quiet', pid: process.pid, cwd: box.root, kind: 'bg', status: 'idle', startedAt: BASE - 9000 }))
  mkdirSync(dirname(transcript), { recursive: true })
  const at = (ms: number) => new Date(BASE + ms).toISOString()
  const use = { type: 'tool_use', id: 'm1', name: 'Monitor', input: { description: 'PR', command: `dominus-watch-pr ${pullUrl(91)} -C /p` } }
  const entries = [
    { type: 'assistant', timestamp: at(-8000), message: { content: [use] } },
    { type: 'user', timestamp: at(-7000), message: { content: [{ type: 'tool_result', tool_use_id: 'm1', content: 'Monitor started (task t91, expires in 30m)' }] } },
  ]
  writeFileSync(transcript, entries.map(e => `${JSON.stringify(e)}\n`).join(''))
  const { d } = agentd()
  const shown = async () => (await d.tick()).find(a => a.id === 'quiet')?.monitors.map(m => [m.event?.line, m.history.map(r => r.events.length)])
  assert.deepEqual(await shown(), [[undefined, [0]]])
  const line = '[stage] lint passed for aaaaaaaa | lint ✓ · unit ⏳'
  saveState(`${prBase({ host: 'github.com', project: PROJECT }, 91)}.quiet.json`, { events: new Set(), quiet: [{ at: BASE - 1000, line }] })
  assert.deepEqual(await shown(), [[line, [1]]])
})

test('step hands on the state and marks the tab, then only what changed', async () => {
  const { d, tmux, tick, procs, states, steps } = agentd()
  procs.push(MONITOR)
  d.scanNow()
  await d.step()
  assert.equal(states.length, 1)
  assert.equal(states[0].at, BASE)
  assert.deepEqual(states[0].agents.map(a => a.id).sort(), IDS)
  assert.deepEqual(tmux.tmuxCalls(), [
    ['tmux', '-L', 'tabs-sock', 'set', '-w', '-t', '@1', '@agent', '▲', ';', 'set', '-w', '-t', '@1', '@agent_fg', '#f0ab50'],
  ])
  tick(1000)
  tmux.calls.length = 0
  await d.step()
  assert.deepEqual(states.map(x => x.isListed), [false, true], 'the job list arriving is a change')
  assert.deepEqual(tmux.tmuxCalls(), [])
  tick(1000)
  await d.step()
  assert.equal(states.length, 2)
  assert.deepEqual(steps, [BASE, BASE + 1000, BASE + 2000])
})

test('clearTabs takes the marks off once agentd stops', async () => {
  const { d, tmux } = agentd()
  await d.step()
  tmux.calls.length = 0
  await d.clearTabs()
  assert.deepEqual(tmux.tmuxCalls(), [['tmux', '-L', 'tabs-sock', 'set', '-wu', '-t', '@1', '@agent', ';', 'set', '-wu', '-t', '@1', '@agent_fg']])
})

const TAB_MARK = ['tmux', '-L', 'tabs-sock', 'set', '-w', '-t', '@1', '@agent', '▲', ';', 'set', '-w', '-t', '@1', '@agent_fg', '#f0ab50']
const TAB_CLEAR = ['tmux', '-L', 'tabs-sock', 'set', '-wu', '-t', '@1', '@agent', ';', 'set', '-wu', '-t', '@1', '@agent_fg']

test('a step still reading the panes when agentd stops marks no tab after they are cleared', async () => {
  const release = Promise.withResolvers<void>()
  const reading = Promise.withResolvers<void>()
  let isHeld = false
  const { d, tmux, tick } = agentd({
    held: args => {
      if (!isHeld || args[2] !== 'list-panes') return
      isHeld = false
      reading.resolve()
      return release.promise
    },
  })
  await d.step()
  tick(1000)
  tmux.calls.length = 0
  isHeld = true
  const late = d.step()
  await reading.promise
  d.stop()
  await d.clearTabs()
  release.resolve()
  await late
  assert.deepEqual(tmux.tmuxCalls(), [TAB_CLEAR])
})

test('a mark on its way to tmux when agentd stops lands before the tabs are cleared', async () => {
  const release = Promise.withResolvers<void>()
  const marking = Promise.withResolvers<void>()
  const { d, tmux } = agentd({
    held: args => {
      if (args[2] !== 'set' || args[3] !== '-w') return
      marking.resolve()
      return release.promise
    },
  })
  const late = d.step()
  await marking.promise
  d.stop()
  const clearing = d.clearTabs()
  await new Promise(setImmediate)
  assert.deepEqual(tmux.tmuxCalls(), [TAB_MARK])
  release.resolve()
  await Promise.all([late, clearing])
  assert.deepEqual(tmux.tmuxCalls(), [TAB_MARK, TAB_CLEAR])
})

test('with tmux failing, a tick still classifies, and no tab is linked or unlinked', async () => {
  const { d, tmux, states } = agentd({ fail: true })
  const agents = await d.step()
  assert.deepEqual(agents.map(a => a.id).sort(), IDS)
  assert.equal(agents.find(a => a.id === 'tabperm')!.pane, null)
  assert.equal(states.length, 1)
  assert.deepEqual(tmux.tmuxCalls(), [])
})

const JOBS = [
  { id: 'stop1', sessionId: 'stopped-session', kind: 'background', name: 'nightly fix', cwd: '/p/dominus/.claude/worktrees/fix-it', startedAt: BASE - 3_600_000, state: 'blocked' },
  { id: 'job1', sessionId: 'bgjob', kind: 'background', name: 'nightly', cwd: '/p/dot-demo', startedAt: BASE, pid: process.pid, state: 'working' },
  { id: 'tab1', sessionId: 'tabperm', kind: 'interactive', cwd: '/p/dot-demo', startedAt: BASE, pid: process.pid },
]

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

test('a job that moved into a worktree is placed there, on its branch, as Claude Code recorded it', async t => {
  setRestart(false)
  const wt = '/p/dominus/.claude/worktrees/logs-and-watchers'
  const dir = join(box.claude, 'jobs', 'moved1')
  mkdirSync(dir, { recursive: true })
  t.after(() => rmSync(dir, { recursive: true, force: true }))
  writeFileSync(join(dir, 'state.json'), JSON.stringify({ cwd: '/p', worktreePath: wt, worktreeBranch: 'worktree-logs-and-watchers' }))
  const seen: Job[][] = []
  const moved = { id: 'moved1', sessionId: 'moved-session', kind: 'background', name: 'log watcher redesign', cwd: '/p', startedAt: BASE - 3_600_000, state: 'blocked' }
  const { d } = agentd({ jobs: [...JOBS, moved], onJobs: jobs => seen.push(jobs) })
  const a = (await listedTick(d)).find(x => x.id === 'moved-session')
  assert.deepEqual([a?.cwd, a?.repo, a?.worktree, a?.branch], [wt, 'dominus', 'logs-and-watchers', 'worktree-logs-and-watchers'])
  const listed = seen.at(-1)?.find(j => j.id === 'moved1')
  assert.deepEqual([listed?.cwd, listed?.branch], [wt, 'worktree-logs-and-watchers'])
  assert.deepEqual(seen.at(-1)?.find(j => j.id === 'stop1')?.cwd, '/p/dominus/.claude/worktrees/fix-it')
})

test('agentd keeps the last list of jobs when claude can’t give a new one, and tells the history again', async () => {
  setRestart(false)
  const seen: Job[][] = []
  const { d, jobs, tick } = agentd({ jobs: JOBS, onJobs: list => seen.push(list) })
  await d.tick()
  tick(1000)
  await d.tick()
  assert.equal(jobs.asked, 1)
  jobs.list = null
  tick(5000)
  await d.tick()
  await d.jobsListed()
  assert.equal(jobs.asked, 2)
  const after = await d.tick()
  assert.deepEqual(after.filter(a => a.stopped).map(a => a.id), ['stopped-session'])
  assert.deepEqual(seen.map(list => list.map(j => j.id)), [['stop1', 'job1'], ['stop1', 'job1']], 'the history is told the same jobs again')
})

test('a clock set back an hour stops neither the look at the jobs nor the wait for a hosted agent to come up', async t => {
  setRestart(false)
  const { d, jobs, tick } = agentd({ jobs: JOBS })
  await listedTick(d)
  tick(-3_600_000)
  await d.tick()
  tick(31_000)
  jobs.list = [...JOBS, { id: 'late1', sessionId: 'late-session', kind: 'background', name: 'late fix', cwd: '/p', startedAt: BASE - 7_200_000, state: 'blocked' }]
  const agents = await listedTick(d)
  assert.ok(agents.some(a => a.id === 'late-session' && a.stopped), 'the jobs were not listed again')
  const w = hostedWorld(t)
  w.job()
  await w.shown()
  w.tick(-3_600_000)
  await w.shown()
  w.tick(20_000)
  assert.deepEqual((await w.shown()).map(a => a[3]), ['needs'])
})

test('until the job list has been read once, a stopped agent’s approvals stay and no empty list reaches the history', async () => {
  setRestart(false)
  const dismissed: string[] = []
  const seen: string[][] = []
  const { d, run, jobs, states, tick } = agentd({ jobs: null, dismissed, onJobs: list => seen.push(list.map(j => j.id)) })
  mkdirSync(join(run, 'approvals'))
  writeFileSync(join(run, 'approvals', 'p-stopped.json'), JSON.stringify({ id: 'p-stopped', kind: 'retry', status: 'pending', claude_session: 'stopped-session', at: BASE }))
  const pass = async (n: number) => {
    for (let i = 0; i < n; i++) {
      await d.step()
      await d.jobsListed()
      tick(6000)
    }
  }
  await pass(15)
  assert.deepEqual([dismissed, seen, states.some(s => s.isListed)], [[], [], false])
  jobs.list = JOBS
  await pass(12)
  assert.deepEqual([dismissed, seen[0], states.at(-1)?.isListed], [[], ['stop1', 'job1'], true])
})

test('without Claude Code installed, a closed agent’s approvals leave as on any computer', async () => {
  setRestart(false)
  const dismissed: string[] = []
  const { d, run, tick } = agentd({ jobs: null, hasClaude: false, dismissed })
  mkdirSync(join(run, 'approvals'))
  writeFileSync(join(run, 'approvals', 'p-gone.json'), JSON.stringify({ id: 'p-gone', kind: 'retry', status: 'pending', claude_session: 'gone-session', at: BASE }))
  for (let i = 0; i < 20; i++) {
    await d.step()
    await d.jobsListed()
    tick(6000)
  }
  assert.deepEqual(dismissed, ['p-gone'])
})

test('where the job list can never be read, the history still gets the hosted jobs after a while', async () => {
  const seen: string[][] = []
  const { d, tick } = agentd({ jobs: null, onJobs: list => seen.push(list.map(j => j.id)) })
  for (let i = 0; i < 2; i++) {
    await d.tick()
    await d.jobsListed()
    tick(121_000)
  }
  assert.deepEqual(seen, [[]])
})

test('a stopped job whose session is live again is not listed twice', async () => {
  setRestart(false)
  const { d } = agentd({ jobs: [{ ...JOBS[0], sessionId: 'done' }] })
  const agents = await listedTick(d)
  assert.deepEqual(agents.filter(a => a.id === 'done').map(a => Boolean(a.stopped)), [false])
})

const MONITOR_JOB = { id: 'mon1', sessionId: 'stopped-monitor', kind: 'background', name: 'pipeline ci', cwd: '/p/ci', startedAt: BASE - 3_600_000, state: 'blocked' }
mkdirSync(join(box.claude, 'projects', '-p-ci'), { recursive: true })
writeFileSync(
  join(box.claude, 'projects', '-p-ci', 'stopped-monitor.jsonl'),
  `${JSON.stringify({ type: 'user', timestamp: new Date(BASE).toISOString(), message: { role: 'user', content: '<command-name>/pr-babysit</command-name>\n<command-args>gh ci@main</command-args>' } })}\n`,
)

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

const STARTING_JOB = { id: 'new1', sessionId: 'starting', kind: 'background', name: 'add a dark theme\n\nkeep the accent color', cwd: '/p/web', startedAt: BASE, state: 'working' }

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
  assert.equal(mon?.prompt, '/pr-babysit gh ci@main')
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

test('with Restart stopped agents on, each stopped task agent is restarted once per login, and a monitor is left to the monitor resumer', async () => {
  setRestart(true)
  const { d, run, restarted, tick, jobs } = agentd({ jobs: [...JOBS, MONITOR_JOB] })
  for (let i = 0; i < 3; i++) {
    await d.tick()
    await d.jobsListed()
    tick(5000)
  }
  assert.equal(jobs.asked, 3)
  assert.deepEqual(restarted, ['stop1'])
  assert.ok(existsSync(join(run, 'restarted', 'stop1')))
  setRestart(false)
})

test('Restart stopped agents leaves an agent that saved no conversation stopped, since a restart would run its first prompt again', async () => {
  setRestart(true)
  const saved = '11111111-1111-4111-8111-111111111111'
  const never = '22222222-2222-4222-8222-222222222222'
  const logs = join(box.root, 'agy', 'brain', saved, '.system_generated', 'logs')
  mkdirSync(logs, { recursive: true })
  writeFileSync(join(logs, 'transcript_full.jsonl'), '')
  const { d, run, tmux } = agentd()
  mkdirSync(join(run, 'jobs'), { recursive: true })
  for (const [id, sessionId] of [['5a5e0001', saved], ['0e0e0002', never]])
    writeFileSync(join(run, 'jobs', `${id}.json`), JSON.stringify({ id, coder: 'antigravity', sessionId, cwd: '/p/dominus', name: 'fix', program: 'agy', args: [], prompt: 'fix it', startedAt: BASE - 3_600_000 }))
  const agents = await listedTick(d)
  assert.deepEqual(agents.filter(a => a.stopped).map(a => a.jobId).sort(), ['0e0e0002', '5a5e0001'])
  await new Promise(setImmediate)
  assert.deepEqual(tmux.calls.filter(c => c.includes('new-session')).map(c => c[c.indexOf('-s') + 1]), ['5a5e0001'])
  setRestart(false)
})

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

test('the job list is asked for with --all, because without it Claude Code leaves out a job that died mid-turn', async () => {
  setRestart(false)
  const run = join(box.root, `run-${Math.random().toString(36).slice(2)}`)
  for (const d of ['reviewed', 'stopped', 'clients']) mkdirSync(join(run, d), { recursive: true })
  const runner: Runner = async args => ({ ok: true, out: args.includes('agents') ? JSON.stringify(args.includes('--all') ? REBOOT_JOBS : []) : '', err: '', exit: 0 })
  const d = createAgentd({ runner, now: () => BASE, claudeDir: box.claude, run, state: run, approvals: join(run, 'approvals'), tabsSocket: 'tabs-sock', scanProcs: () => [] })
  try {
    assert.ok((await listedTick(d)).some(a => a.id === 'mid-turn'))
  } finally {
    d.stop()
  }
})

test('a failed job leaves the board three days after its last write', async () => {
  setRestart(false)
  const { d, tick } = agentd({ jobs: REBOOT_JOBS })
  assert.ok((await listedTick(d)).some(a => a.id === 'mid-turn'))
  tick(3 * DAY)
  assert.ok(!(await listedTick(d)).some(a => a.id === 'mid-turn'))
})

test('a hosted agent lost in a reboot shows for three days from when that was noticed, however old its transcript', async () => {
  setRestart(false)
  const { d, run, tick } = agentd()
  const jobs = join(run, 'jobs')
  mkdirSync(jobs, { recursive: true })
  const write = (id: string, o: object) => writeFileSync(join(jobs, `${id}.json`), JSON.stringify({ id, coder: 'claude', sessionId: `s-${id}`, cwd: '/p/dominus', name: id, program: 'claude', args: [], startedAt: BASE - 9 * DAY, ...o }))
  write('aa11bb22', {})
  write('cc33dd44', { endedAt: BASE - 8 * DAY, exitCode: 1 })
  const failed = async () => (await listedTick(d)).filter(a => a.failed).map(a => a.jobId)
  assert.deepEqual(await failed(), ['aa11bb22'])
  tick(3 * DAY)
  assert.deepEqual(await failed(), [])
})

test('a hosted Claude session, whose own file says interactive, is a background agent with its job and role', async t => {
  const { d, run } = agentd()
  const jobs = join(run, 'jobs')
  mkdirSync(jobs, { recursive: true })
  const file = join(box.claude, 'sessions', 'hosted-1.json')
  t.after(() => rmSync(file, { force: true }))
  writeFileSync(file, JSON.stringify({ sessionId: 'hosted-1', pid: process.pid, cwd: '/p/dominus', kind: 'interactive', status: 'busy', startedAt: BASE }))
  writeFileSync(join(jobs, 'aa11bb22.json'), JSON.stringify({ id: 'aa11bb22', coder: 'claude', sessionId: 'hosted-1', cwd: '/p/dominus', name: 'QA logs', program: 'claude', args: [], startedAt: BASE, settings: '{"env":{"DOMINUS_ROLE":"logs"}}' }))
  const a = (await d.tick()).find(x => x.id === 'hosted-1')
  assert.deepEqual([a?.kind, a?.jobId, a?.role], ['bg', 'aa11bb22', 'logs'])
})

type HostedWorld = { session: (over?: object) => void; job: (over?: object) => void; read: () => { sessionId: string; worktreePath?: string; hasStarted?: boolean }; shown: () => Promise<unknown[][]>; isStarting: () => Promise<boolean>; title: () => Promise<string | undefined>; tick: (ms: number) => void }
function hostedWorld(t: { after: (fn: () => void) => void }): HostedWorld {
  const child = spawn('sleep', ['60'], { stdio: 'ignore' })
  t.after(() => child.kill())
  const pid = child.pid ?? 0
  const { d, run, tick } = agentd({ hosted: () => `aa11bb22\t%1\t${pid}\t0\t\t/p/dominus` })
  const path = join(run, 'jobs', 'aa11bb22.json')
  mkdirSync(join(run, 'jobs'), { recursive: true })
  const file = join(box.claude, 'sessions', 'hosted-2.json')
  t.after(() => rmSync(file, { force: true }))
  return {
    session: over => writeFileSync(file, JSON.stringify({ sessionId: 'hosted-2', pid, cwd: '/p/dominus', kind: 'interactive', status: 'idle', startedAt: BASE, ...over })),
    job: over => writeFileSync(path, JSON.stringify({ id: 'aa11bb22', coder: 'claude', sessionId: 'hosted-2', cwd: '/p/dominus', name: 'fix', program: 'claude', args: [], startedAt: BASE, ...over })),
    read: () => JSON.parse(readFileSync(path, 'utf8')),
    shown: async () => (await d.tick()).filter(a => a.jobId === 'aa11bb22' || a.id.startsWith('hosted-') || a.id === 'cleared').map(a => [a.id, a.kind, a.jobId, a.state]),
    isStarting: async () => (await d.tick()).some(a => a.jobId === 'aa11bb22' && a.isStarting === true),
    title: async () => (await d.tick()).find(a => a.jobId === 'aa11bb22')?.title,
    tick,
  }
}

test('a /clear in a hosted agent keeps it one agent with its job, and a restart then resumes the new session', async t => {
  const w = hostedWorld(t)
  w.job()
  w.session({ sessionId: 'cleared' })
  assert.deepEqual(await w.shown(), [['cleared', 'bg', 'aa11bb22', 'idle']])
  assert.equal(w.read().sessionId, 'cleared')
})

test('a hosted agent’s job follows it into a worktree and back', async t => {
  const w = hostedWorld(t)
  w.job()
  w.session({ cwd: '/p/dominus/.claude/worktrees/fix' })
  await w.shown()
  assert.equal(w.read().worktreePath, '/p/dominus/.claude/worktrees/fix')
  w.session()
  await w.shown()
  assert.equal(w.read().worktreePath, undefined)
})

test('a hosted Claude that writes no session within 20 seconds needs the user, because it is asking something at startup', async t => {
  const w = hostedWorld(t)
  w.job()
  assert.deepEqual(await w.shown(), [['hosted-2', 'bg', 'aa11bb22', 'working']])
  w.tick(20_000)
  assert.deepEqual(await w.shown(), [['hosted-2', 'bg', 'aa11bb22', 'needs']])
  w.session()
  assert.deepEqual(await w.shown(), [['hosted-2', 'bg', 'aa11bb22', 'idle']])
})

test('a hosted agent is starting until its own session shows, and its job then remembers it started', async t => {
  const w = hostedWorld(t)
  w.job()
  assert.deepEqual([await w.isStarting(), w.read().hasStarted], [true, undefined])
  w.session()
  assert.deepEqual([await w.isStarting(), w.read().hasStarted], [false, true])
})

test('a hosted agent that is starting goes by the name you gave it, or by the first line of its prompt, cut short', async t => {
  const w = hostedWorld(t)
  w.job({ name: 'speed-up-the-slow', prompt: 'Speed up the slow import\n\nIt takes a minute on big files' })
  assert.equal(await w.title(), 'Speed up the slow import')
  w.job({ name: 'speed-up-the-slow', prompt: 'x'.repeat(80) })
  assert.equal(await w.title(), `${'x'.repeat(59)}…`)
  w.job({ name: 'speed-up-the-slow', prompt: 'Speed up the import\n\nThe prompt has images attached: [Image #1] is /tmp/a.png. Read each one with the Read tool before you start.' })
  assert.equal(await w.title(), 'Speed up the import')
  w.job({ name: 'monitor #12', nameSource: 'user', prompt: '/dominus:pr-babysit https://example.com/pull/12' })
  assert.equal(await w.title(), 'monitor #12')
  w.job({ name: 'fix' })
  assert.equal(await w.title(), 'fix')
})

test('a session resumed by hand after its hosted job ended is not that job', async t => {
  const w = hostedWorld(t)
  w.job({ endedAt: BASE, stoppedByUser: true })
  w.session()
  assert.deepEqual(await w.shown(), [['hosted-2', 'term', null, 'idle']])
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

test('a resting agent in a folder where another one works or waits is marked, since its changes can still move', async () => {
  const { toReview } = await import('./tick.ts')
  const a = (id: string, cwd: string, state: string) => ({ id, cwd, state, since: 1, monitors: [] }) as unknown as import('./classify.ts').Agent
  const listed = toReview([a('done', '/a', 'done'), a('works', '/a', 'working'), a('idle', '/b', 'idle'), a('asks', '/c', 'needs'), a('beside', '/c', 'idle'), a('nowhere', '', 'idle')])
  assert.deepEqual(listed.map(x => [x.id, x.isMoving]), [['done', true], ['idle', false], ['beside', true]])
})

test('every tmux and claude call from the tick has a time limit, so one hung tmux server or claude call can’t stall every later tick', async () => {
  setRestart(true)
  const run = join(box.root, `run-${Math.random().toString(36).slice(2)}`)
  for (const d of ['reviewed', 'stopped', 'clients']) mkdirSync(join(run, d), { recursive: true })
  const calls: { args: string[]; timeout: number }[] = []
  const runner: Runner = async (args, opts) => {
    calls.push({ args, timeout: Number(opts?.timeout ?? 0) })
    return { ok: true, out: args.includes('agents') ? JSON.stringify(JOBS) : '', err: '', exit: 0 }
  }
  let clock = BASE
  const d = createAgentd({ runner, now: () => clock, claudeDir: box.claude, run, state: run, approvals: join(run, 'approvals'), tabsSocket: 'tabs-sock', scanProcs: () => [] })
  try {
    await d.tick()
    clock += 5000
    await d.tick()
    await d.jobsListed()
    for (const end = Date.now() + 5000; !calls.some(c => c.args.includes('respawn')) && Date.now() < end; ) await new Promise(r => setTimeout(r, 5))
    const kinds = (a: string[]) => (a.includes('respawn') ? 'claude respawn' : a.includes('agents') ? 'claude agents' : a[0] === 'tmux' ? 'tmux' : a.join(' '))
    assert.deepEqual([...new Set(calls.map(c => kinds(c.args)))].sort(), ['claude agents', 'claude respawn', 'tmux'])
    assert.deepEqual(
      calls.filter(c => !(c.timeout > 0)).map(c => c.args),
      [],
      'Give every tmux and claude call from the tick and the agent routes a timeout. One hung tmux server or claude stop would otherwise stall every later tick.',
    )
  } finally {
    d.stop()
    setRestart(false)
  }
})
