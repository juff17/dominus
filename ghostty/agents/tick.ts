// The agent watch's work, one tick at a time, with what it touches passed in
// so a test can run it against a fixture. dominusd owns the process (daemon/
// dominusd.ts and watch.ts): the pid file, the loop and when to exit.

import { existsSync, mkdirSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { logger, warnOnce } from '../core/log.ts'
import { CLAUDE_DIR, LAYOUT_SOCKET, RUN, STATE, TABS_SOCKET, claudeBin } from '../core/paths.ts'
import { contract } from '../core/contract.ts'
import { type Runner, run as runProc } from '../core/proc.ts'
import { type Tmux, tmuxOf } from '../core/tmux.ts'
import { load as settings } from '../settings/settings.ts'
import { type Agent, type Alive, type Paired, type ReviewChecker, classify, pairParked } from './classify.ts'
import { goneMarks, pruneStopRequests, review, reviews, stoppedTasks } from './marks.ts'
import { aliveIn, scanProcs as scanAllProcs } from '../core/procfs.ts'
import { sessions } from './sessions.ts'
import { HUB_SHOWN_FORMAT, PANE_FORMAT, type Pane, hubUnlinkArgs, paneOf, parseHubShown, parsePanes, tabMarkArgs } from './panes.ts'
import { transcriptReader } from './tail.ts'
import { type Dismiss, orphanSweeper } from './orphans.ts'
import { watches } from './board.ts'
import { parseJobs, shown, stoppedAgent, stoppedJobs } from './stopped.ts'
import { respawnOnce } from './respawn.ts'

export const TICK_MS = 1000
const PROC_SCAN_MS = 5000
const PRUNE_MS = 10 * 60 * 1000
const JOBS_SCAN_MS = 5000
// How long the orphan sweep waits for a first list of background jobs
// before it goes on without one (orphans.ts UNLISTED_KEEP_MS).
const JOBS_WAIT_MS = 2 * 60 * 1000
const LIST_TIMEOUT_MS = 5000
const RESPAWN_TIMEOUT_MS = 60_000

const log = logger('watch')

// What the watch saw on its latest tick, which dominusd serves.
// `tabServer` is the tab server's start time ('' unknown), which a recorded
// pane id is only good for (services/todos/agent.ts).
export type AgentdState = { at: number; agents: Agent[]; tabServer?: string }

// A pane list of every tab can be long. A tmux server that hangs mustn't
// hang the watch, and every client's board with it: a call cut off reads as
// "tmux knows nothing" (no panes, no marks), as any failure does, and the
// next tick asks again. claude's calls give their own, longer, limits.
const MAX_BUFFER = 8 * 1024 * 1024
const TMUX_MS = 3000
const runBig: Runner = (args, opts) => runProc(args, { maxBuffer: MAX_BUFFER, timeout: TMUX_MS, ...opts })

const CLAUDE = claudeBin()

// Runs claude with a time limit, so one that hangs can't stop the ticks.
const runClaude = (args: string[], timeout: number) => runBig([CLAUDE, ...args], { timeout })

// `claude agents --json --all`, the background sessions Claude Code keeps,
// failed ones too (stopped.ts); null when it failed.
const LIST_JOBS = ['agents', '--json', '--all']
async function listJobsDefault(): Promise<string | null> {
  const r = await runClaude(LIST_JOBS, LIST_TIMEOUT_MS)
  if (!r.ok) warnOnce(log, 'command failed', new Error(r.err), { cmd: [CLAUDE, ...LIST_JOBS] })
  return r.ok ? r.out : null
}

export type Restart = (jobId: string) => Promise<{ ok: boolean; err: string }>

// Shared with a restart a client asked for (respawn.ts), so the two never
// respawn one job at once.
const restartDefault: Restart = jobId => respawnOnce(jobId, () => runClaude(['respawn', jobId], RESPAWN_TIMEOUT_MS))

export type AgentdOptions = {
  // Runs tmux; a failure reads as "tmux knows nothing" (no server, no such
  // session).
  runner?: Runner
  now?: () => number
  claudeDir?: string
  // The runtime folder (stop marks, approvals) and the state folder (review
  // marks).
  run?: string
  state?: string
  tabsSocket?: string
  layoutSocket?: string
  scanProcs?: () => string[] | null
  // How a proposal whose session ended is dropped (orphans.ts).
  dismiss?: Dismiss
  listJobs?: () => Promise<string | null>
  restart?: Restart
  // For --once: a look that changes nothing. No review marks, no pruning, no
  // proposals dropped and no agent restarted.
  readOnly?: boolean
  // Reads the files each finished agent changed against its Viewed marks,
  // for Settings' hub.doneUntil on `reviewed` (services/review.ts). Without
  // one, Done waits only for the reply to be read.
  review?: ReviewChecker
  // Each new state: dominusd serves it.
  onState?: (state: AgentdState) => void
  // Every step's time, changed or not, so dominusd can tell a watch that's
  // behind from one with nothing new to say.
  onStep?: (at: number) => void
}

// One agent per session id: `claude --resume <id>` (or -c) in a second tab
// while the first is open runs two processes on one session, and two cards
// with one id would have an action meant for one land on the other. The one
// in a tab wins, as answering and Go can reach it.
export function oneEach(agents: Agent[]): Agent[] {
  const kept = new Map<string, Agent>()
  for (const a of agents) {
    const had = kept.get(a.id)
    if (!had || (!had.pane && a.pane)) kept.set(a.id, a)
  }
  return agents.filter(a => kept.get(a.id) === a)
}

export type Agentd = {
  tick(): Promise<Agent[]>
  // tick, then hand on the state if it changed and update the tabs.
  step(): Promise<Agent[]>
  clearTabs(): Promise<void>
  // The watch is on its way out: a `claude agents --json` still in flight
  // restarts nothing when it lands.
  stop(): void
  scanNow(): void
  // The `claude agents --json` in flight, if any: it runs beside the ticks,
  // and the tick after it ends shows what it found.
  jobsListed(): Promise<void>
}

export function createAgentd({
  runner = runBig,
  now = Date.now,
  claudeDir = CLAUDE_DIR,
  run = RUN,
  state = STATE,
  tabsSocket = TABS_SOCKET,
  layoutSocket = LAYOUT_SOCKET,
  scanProcs = scanAllProcs,
  dismiss,
  listJobs = listJobsDefault,
  restart = restartDefault,
  readOnly = false,
  review: checker,
  onState,
  onStep,
}: AgentdOptions = {}): Agentd {
  const SESSIONS = join(claudeDir, 'sessions')
  const REVIEWED = join(state, 'reviewed')
  const VIEWED = join(state, 'viewed')
  const STOPPED = join(run, 'stopped')
  const STOP_REQUESTS = join(run, contract.files.stopRequests.path)
  // One file per stopped agent the watch has restarted on its own: the runtime
  // folder lasts a login, so each is tried once per login, and one that
  // stops again stays stopped for you to look at.
  const RESTARTED = join(run, 'restarted')
  const orphans = orphanSweeper({ dir: join(run, 'approvals'), sessionsDir: SESSIONS, dismiss })
  const transcripts = transcriptReader(join(claudeDir, 'projects'))
  const servers = tmuxOf({ log, run: runner, socket: tabsSocket, layoutSocket })
  const out = async (call: Tmux, args: string[]): Promise<string | null> => {
    const r = await call(...args)
    return r.ok ? r.out : null
  }

  let marks = new Map<string, string>()
  // Kept from the last list that said, so a tmux call that failed doesn't
  // make every recorded pane look like this server's.
  let tabServer = ''
  // A monitor that started after the last scan isn't in it, so the scan
  // can't tell rather than calling it gone.
  let procs: string[] | null = null
  let procsAt = 0
  let prunedAt = Number.NEGATIVE_INFINITY
  const pruneGone = goneMarks()
  const alive: Alive = (cmd, since) => (since > procsAt ? null : aliveIn(procs, cmd))
  let last = ''
  let stopped: Agent[] = []
  // Each stopped job's agent, by job and session, so its transcript isn't
  // looked for again every scan. One that runs again leaves the list, and is
  // read afresh when it stops.
  const stoppedCache = new Map<string, Agent>()
  let jobsAt = Number.NEGATIVE_INFINITY
  let listing: Promise<void> | null = null
  let jobsKnown = false
  const startedAt = now()
  let unlinked = false
  let stopping = false

  const listPanes = () => out(servers.tabs, ['list-panes', '-a', '-F', PANE_FORMAT])

  async function panes() {
    const [text, hub] = await Promise.all([listPanes(), out(servers.layout, ['list-panes', '-a', '-F', HUB_SHOWN_FORMAT])])
    const listed = parsePanes(text, parseHubShown(hub))
    // With the layout's panes unknown, a tab behind the hub would count as
    // looked at and its reply as read: nothing is, this tick.
    if (hub === null) for (const p of listed.panes.values()) p.looked = false
    return listed
  }

  // One tmux call per command: tabMarkArgs says why.
  async function runEach(commands: string[][]) {
    for (const args of commands) await servers.tabs(...args)
  }

  function reviewed(live: Set<string>, at: number): Map<string, number> {
    const seen = reviews(REVIEWED, live)
    // None live may be a sessions folder that couldn't be read. A stopped
    // job's session keeps its marks: it can be restarted. So nothing goes
    // before the jobs have been listed (or the wait for them is over), or a
    // stopped job's old marks would go on every dominusd start.
    if (!readOnly && live.size && (jobsKnown || at - startedAt >= JOBS_WAIT_MS) && at - prunedAt >= PRUNE_MS) {
      prunedAt = at
      const kept = new Set([...live, ...stopped.map(a => a.id)])
      for (const [path, removed] of [
        [REVIEWED, pruneGone(REVIEWED, name => name, kept, at)],
        [VIEWED, pruneGone(VIEWED, name => name.split('.')[0] ?? '', kept, at)],
        [STOPPED, pruneGone(STOPPED, name => name.split('.')[0] ?? '', kept, at)],
        [STOP_REQUESTS, pruneStopRequests(STOP_REQUESTS, at)],
      ] as const)
        if (removed) log.info('marks pruned', { path, removed })
    }
    return seen
  }

  function agentOf({ session: s, viewer }: Paired, panes: Map<string, Pane>, seen: Map<string, number>, stopped: Map<string, Set<string>>, at: number, byFiles: boolean): Agent {
    const t = transcripts.read(s)
    const subs = s.status === 'waiting' ? transcripts.subagents(s) : []
    const pane = paneOf(viewer ?? s, panes)
    if (pane?.looked) {
      if (!readOnly) review(REVIEWED, s.sessionId)
      seen.set(s.sessionId, at)
    }
    const files = byFiles ? (checker?.get(s.sessionId) ?? null) : null
    return classify({ session: s, t, subs, pane, reviewedAt: seen.get(s.sessionId) ?? 0, review: files, alive, stopped: stopped.get(s.sessionId), now: at })
  }

  // Not awaited by the tick: claude can take seconds to answer, and the
  // board shouldn't wait for it.
  function refreshStopped(live: Set<string>, at: number): void {
    if (listing || at - jobsAt < JOBS_SCAN_MS) return
    jobsAt = at
    listing = listJobs()
      .then(text => readJobs(text, live))
      .catch(err => warnOnce(log, 'agent list unreadable', err, { cmd: [CLAUDE, ...LIST_JOBS] }))
      .finally(() => {
        listing = null
      })
  }

  function readJobs(text: string | null, live: Set<string>): void {
    if (text === null) return
    let jobs: ReturnType<typeof parseJobs> = null
    try {
      jobs = parseJobs(JSON.parse(text))
    } catch (err) {
      warnOnce(log, 'agent list unreadable', err, { cmd: [CLAUDE, ...LIST_JOBS] })
      return
    }
    if (!jobs) {
      warnOnce(log, 'agent list unreadable', new Error('not a list'), { cmd: [CLAUDE, ...LIST_JOBS] })
      return
    }
    jobsKnown = true
    const keys = new Set<string>()
    const at = now()
    // An old failed one stays cached, so its transcript isn't looked for
    // again every scan only to be left off.
    stopped = stoppedJobs(jobs, live, at).flatMap(j => {
      const key = `${j.id}\0${j.sessionId}\0${j.state}`
      keys.add(key)
      let agent = stoppedCache.get(key)
      if (!agent) stoppedCache.set(key, (agent = stoppedAgent(join(claudeDir, 'projects'), j)))
      return shown(j, agent.since, at) ? [agent] : []
    })
    for (const key of stoppedCache.keys()) if (!keys.has(key)) stoppedCache.delete(key)
    if (!readOnly && !stopping && settings()['hub.restartStopped']) restartStopped(stopped)
  }

  function restartStopped(agents: Agent[]): void {
    // A monitor's session comes back without its watcher, as tools aren't run
    // again, so only task agents are restarted.
    for (const a of agents.filter(x => !watches(x))) {
      const mark = join(RESTARTED, a.jobId!)
      if (existsSync(mark)) continue
      try {
        mkdirSync(RESTARTED, { recursive: true })
        writeFileSync(mark, '')
      } catch (err) {
        // Without the mark it would be tried again every scan.
        warnOnce(log, 'restart not marked', err, { path: mark })
        continue
      }
      const started = now()
      log.info('agent restarting', { id: a.jobId, title: a.title })
      restart(a.jobId!)
        .then(r => {
          const fields = { id: a.jobId, ms: now() - started }
          if (r.ok) log.info('agent restarted', fields)
          else log.error('agent not restarted', { ...fields, err: r.err })
        })
        .catch(err => log.error('agent not restarted', { id: a.jobId, err }))
    }
  }

  function refreshProcs(agents: Agent[], at: number): void {
    const wanted = agents.some(a => a.monitors.some(m => !m.ended))
    if (!wanted) procs = null
    else if (at - procsAt > PROC_SCAN_MS) {
      procs = scanProcs()
      procsAt = at
    }
  }

  async function tick() {
    const at = now()
    const list = sessions(SESSIONS)
    // A stopped background job has no session file but can be restarted,
    // and its proposals heard again then: its session counts as live.
    // Not before the jobs were listed once: an empty list then is unknown,
    // and a stopped job's proposals would go with it.
    // One that never comes (an older claude, a list that won't parse) only
    // makes the sweep keep proposals a while longer, not for good.
    if (!readOnly && (jobsKnown || at - startedAt >= JOBS_WAIT_MS)) {
      if (!jobsKnown) warnOnce(log, 'orphan sweep without the job list', new Error('no list of background jobs yet'), { ms: at - startedAt })
      orphans.sweep(new Set([...list.map(s => s.sessionId), ...stopped.map(a => a.id)]), at, jobsKnown).catch(err => log.error('orphan sweep failed', { err }))
    }
    const listed = await panes()
    marks = listed.marks
    if (listed.server) tabServer = listed.server
    const pairs = pairParked(list)
    const live = new Set(pairs.map(p => p.session.sessionId))
    const seen = reviewed(live, at)
    const stoppedMonitors = stoppedTasks(STOPPED)
    const byFiles = Boolean(checker) && settings()['hub.doneUntil'] === 'reviewed'
    // One session that can't be read is left off the board, not the board
    // left unwritten.
    const agents = pairs.flatMap(p => {
      try {
        return [agentOf(p, listed.panes, seen, stoppedMonitors, at, byFiles)]
      } catch (err) {
        warnOnce(log, 'session not read', err, { id: p.session.sessionId })
        return []
      }
    })
    // Finished task agents, read for the next tick: a watcher never shows in
    // Done, and a stopped job has no turn to finish.
    checker?.refresh(byFiles ? agents.filter(a => (a.state === 'done' || a.state === 'idle') && a.cwd && !watches(a)).map(a => ({ id: a.id, cwd: a.cwd, since: a.since })) : [], at)
    refreshStopped(live, at)
    agents.push(...stopped.filter(a => !live.has(a.id)))
    transcripts.keep(live)
    refreshProcs(agents, at)
    return oneEach(agents)
  }

  // Only a state that changed goes on: dominusd publishes what it's given.
  function hand(agents: Agent[]) {
    const body = JSON.stringify([tabServer, agents])
    if (body === last) return
    last = body
    onState?.({ at: now(), agents, tabServer })
  }

  async function markTabs(agents: Agent[], marked = marks) {
    await runEach(tabMarkArgs(agents, marked))
  }

  // A pane list taken now rather than at the start of the tick, so an unlink
  // aims at the index the tab is at now.
  async function unlinkWorkspaceTabs() {
    const listed = await listPanes()
    if (listed === null) return false
    await runEach(hubUnlinkArgs(listed))
    return true
  }

  async function step() {
    const agents = await tick()
    hand(agents)
    onStep?.(now())
    await markTabs(agents)
    // Only a tab server started by an older version has such tabs, so
    // looking once, at start, is enough: once the pane list is had, that is,
    // as a tab server not up yet is looked at again next tick.
    if (!unlinked) unlinked = await unlinkWorkspaceTabs()
    return agents
  }

  async function clearTabs() {
    await markTabs([], (await panes()).marks)
  }

  return {
    tick,
    step,
    clearTabs,
    stop: () => {
      stopping = true
    },
    scanNow: () => {
      procs = scanProcs()
      procsAt = now()
    },
    jobsListed: async () => {
      await listing
    },
  }
}
