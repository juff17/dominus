import { join } from 'node:path'
import { logger, warnOnce } from '../core/log.ts'
import { CLAUDE_DIR, JOBS_DIR, JOBS_SOCKET, STATE, TABS_SOCKET, claudeBin, hasClaude } from '../core/paths.ts'
import { type FileName, contract, file } from '../core/contract.ts'
import { type Runner, run as runProc } from '../core/proc.ts'
import { type Tmux, tmuxOf } from '../core/tmux.ts'
import { load as settings } from '../settings/settings.ts'
import { type Agent, AgentState, type Alive, type Last, type Named, type Paired, type ReviewChecker, type ToReview, classify, lastSaid, pairParked, repoOf } from './classify.ts'
import { goneMarks, pruneStopRequests, review, reviews, stoppedTasks } from './marks.ts'
import { aliveIn, scanProcs as scanAllProcs } from '../core/procfs.ts'
import { steadyClock } from '../core/steady.ts'
import { type Session, hookedSessions, isHeadless, launchPrompt, sessions } from './sessions.ts'
import { SessionStatus } from './coders/coder.ts'
import { isHooked } from './coders/hooked.ts'
import { PANE_FORMAT, type Pane, paneOf, parsePanes, tabMarkArgs } from './panes.ts'
import { t } from '../core/text.ts'
import { findTranscript, transcriptReader } from './tail.ts'
import { promptTitle } from './text.ts'
import type { Transcript } from './transcript.ts'
import { type Dismiss, orphanSweeper } from './orphans.ts'
import { watches } from './board.ts'
import { type Sighting, formerSessions } from './former.ts'
import { readUptime, startTimes } from './start-times.ts'
import { type Job, allJobs, headOf, isFinished, jobPlacer, shown, stoppedAgent, stoppedJobs } from './stopped.ts'
import { type AgainResult, holdRestart } from './holds.ts'
import { claimRestart, respawnIn, respawnOnce } from './respawn.ts'
import { type JobRoles, jobFacts } from './roles.ts'
import { createHost, mergeJobs } from './coders/host.ts'
import { quietReader } from './watching/quiet.ts'
import { type JobLook, LOOK_MS, jobChanges } from './job-changes.ts'
import { type HostJob, listHostJobs, updateHostJob } from './coders/jobs.ts'

export const TICK_MS = 1000
const PROC_SCAN_MS = 5000
const PRUNE_MS = 10 * 60 * 1000
const JOBS_SCAN_MS = 5000
const JOBS_WAIT_MS = 2 * 60 * 1000
const STARTS_IN_MS = 20_000
const LIST_TIMEOUT_MS = 5000
const RESPAWN_TIMEOUT_MS = 60_000

const log = logger('watch')

export type AgentdState = { at: number; agents: Agent[]; tabServer?: string; isListed?: boolean }

const MAX_BUFFER = 8 * 1024 * 1024
const TMUX_MS = 3000
const runBig: Runner = (args, opts) => runProc(args, { maxBuffer: MAX_BUFFER, timeout: TMUX_MS, ...opts })
const timed =
  (run: Runner): Runner =>
  (args, opts) =>
    run(args, { timeout: TMUX_MS, ...opts })

const CLAUDE = claudeBin()

const runClaude = (run: Runner, args: string[], timeout: number) => run([CLAUDE, ...args], { timeout })

const LIST_JOBS = ['agents', '--json', '--all']
async function listJobsWith(run: Runner): Promise<string | null> {
  const r = await runClaude(run, LIST_JOBS, LIST_TIMEOUT_MS)
  if (!r.ok) warnOnce(log, 'command failed', new Error(r.err), { cmd: [CLAUDE, ...LIST_JOBS] })
  return r.ok ? r.out : null
}

export type Restart = (jobId: string) => Promise<{ ok: boolean; err: string }>

const restartWith =
  (run: Runner): Restart =>
  jobId =>
    respawnOnce(jobId, () => runClaude(run, ['respawn', jobId], RESPAWN_TIMEOUT_MS))

export type AgentdOptions = {
  runner?: Runner
  now?: () => number
  uptime?: () => string
  claudeDir?: string
  jobsDir?: string
  jobsSocket?: string
  run?: string
  state?: string
  approvals?: string
  tabsSocket?: string
  scanProcs?: () => string[] | null
  dismiss?: Dismiss
  listJobs?: () => Promise<string | null>
  isClaudeHere?: () => boolean
  restart?: Restart
  readOnly?: boolean
  review?: ReviewChecker
  onState?: (state: AgentdState) => void
  onStep?: (at: number) => void
  onJobs?: (jobs: Job[]) => void
}

export function oneEach(agents: Agent[]): Agent[] {
  const kept = new Map<string, Agent>()
  for (const a of agents) {
    const had = kept.get(a.id)
    if (!had || (!had.pane && a.pane)) kept.set(a.id, a)
  }
  return agents.filter(a => kept.get(a.id) === a)
}

const isResting = (a: Agent): boolean => a.state === AgentState.Done || a.state === AgentState.Idle

export function toReview(agents: readonly Agent[]): ToReview[] {
  const moving = new Set(agents.filter(a => !isResting(a)).map(a => a.cwd))
  return agents.filter(a => isResting(a) && a.cwd && !watches(a)).map(a => ({ id: a.id, ...(a.formerIds ? { formerIds: a.formerIds } : {}), cwd: a.cwd, since: a.since, isMoving: moving.has(a.cwd) }))
}

export type Agentd = {
  tick(): Promise<Agent[]>
  step(): Promise<Agent[]>
  clearTabs(): Promise<void>
  stop(): void
  scanNow(): void
  jobsListed(): Promise<void>
  lastSaid(a: Pick<Agent, 'id' | 'cwd' | 'coder'>): Last | null
}

export function createAgentd({
  runner = runBig,
  now = Date.now,
  uptime = readUptime,
  claudeDir = CLAUDE_DIR,
  jobsDir = JOBS_DIR,
  jobsSocket = JOBS_SOCKET,
  run,
  state = STATE,
  approvals = file('approvals'),
  tabsSocket = TABS_SOCKET,
  scanProcs = scanAllProcs,
  dismiss,
  listJobs = () => listJobsWith(timed(runner)),
  isClaudeHere = hasClaude,
  restart = restartWith(timed(runner)),
  readOnly = false,
  review: checker,
  onState,
  onStep,
  onJobs,
}: AgentdOptions = {}): Agentd {
  const SESSIONS = join(claudeDir, 'sessions')
  const inRun = (name: FileName): string => (run ? join(run, contract.files[name].path) : file(name))
  const HOOKED = inRun('sessions')
  const REVIEWED = join(state, 'reviewed')
  const VIEWED = join(state, 'viewed')
  const FLAGS = join(state, 'flags')
  const STOPPED = join(state, contract.files.stopped.path)
  const STOP_REQUESTS = join(state, contract.files.stopRequests.path)
  const RESTARTED = inRun('restarted')
  const orphans = orphanSweeper({ dir: approvals, sessionsDir: SESSIONS, dismiss })
  const formerOf = formerSessions(join(state, 'former-sessions.json'), log)
  const rightStarts = startTimes({ file: inRun('sessionStarts'), now, uptime, log, readOnly })
  const transcripts = transcriptReader(join(claudeDir, 'projects'), undefined, now)
  const quiet = quietReader()
  const place = jobPlacer(claudeDir)
  const changes = jobChanges(claudeDir)
  const facts = jobFacts(claudeDir, jobsDir)
  const roles: JobRoles = jobId => facts(jobId).role
  const resumedNames = new Map<string, Named | null>()
  const servers = tmuxOf({ log, run: timed(runner), socket: tabsSocket })
  const hostServers = tmuxOf({ log, run: timed(runner), socket: jobsSocket })
  const host = createHost({ dir: jobsDir, tmux: hostServers.tabs, log, now, projects: join(claudeDir, 'projects') })
  const restartJob: Restart = jobId => (host.has(jobId) ? respawnOnce(jobId, () => host.restart(jobId)) : restart(jobId))
  const out = async (call: Tmux, args: string[]): Promise<string | null> => {
    const r = await call(...args)
    return r.ok ? r.out : null
  }

  let marks = new Map<string, string>()
  let tabServer = ''
  let procs: string[] | null = null
  let procsAt = 0
  let scannedAt = Number.NEGATIVE_INFINITY
  let prunedAt = Number.NEGATIVE_INFINITY
  const pruneGone = goneMarks()
  const alive: Alive = (cmd, since) => (since > procsAt ? null : aliveIn(procs, cmd))
  let last = ''
  let stopped: Agent[] = []
  const stoppedCache = new Map<string, Agent>()
  let jobsAt = Number.NEGATIVE_INFINITY
  let lookedAt = Number.NEGATIVE_INFINITY
  let listing: Promise<void> | null = null
  let jobsKnown = false
  const passed = steadyClock(now)
  const startedAt = passed()
  let stopping = false
  let marking: Promise<void> = Promise.resolve()
  const unseenSince = new Map<string, { at: number; from: number }>()

  const listPanes = () => out(servers.tabs, ['list-panes', '-a', '-F', PANE_FORMAT])

  const panes = async () => parsePanes(await listPanes())

  async function runEach(commands: string[][], isOver = () => false) {
    for (const args of commands) {
      if (isOver()) return
      await servers.tabs(...args)
    }
  }

  function reviewed(live: Set<string>, former: readonly string[], at: number): Map<string, number> {
    const seen = reviews(REVIEWED, live)
    if (!readOnly && live.size && waitedForJobs() && passed() - prunedAt >= PRUNE_MS) {
      prunedAt = passed()
      const kept = new Set([...live, ...stopped.map(a => a.id), ...former])
      for (const [path, removed] of [
        [REVIEWED, pruneGone(REVIEWED, name => name, kept, at)],
        [VIEWED, pruneGone(VIEWED, name => name.split('.')[0] ?? '', kept, at)],
        [FLAGS, pruneGone(FLAGS, name => name.split('.')[0] ?? '', kept, at)],
        [STOPPED, pruneGone(STOPPED, name => name.split('.')[0] ?? '', kept, at)],
        [STOP_REQUESTS, pruneStopRequests(STOP_REQUESTS, at)],
      ] as const)
        if (removed) log.info('marks pruned', { path, removed })
    }
    return seen
  }

  function resumedOf(s: Session, t: Transcript): Named | null {
    if (t.startPrompt || t.names.custom || t.names.agent || t.names.ai) {
      resumedNames.delete(s.sessionId)
      return null
    }
    const from = facts(s.jobId).resumedFrom
    if (!from || from === s.sessionId) return null
    if (resumedNames.has(s.sessionId)) return resumedNames.get(s.sessionId) ?? null
    const { head } = headOf(findTranscript(join(claudeDir, 'projects'), { sessionId: from, cwd: s.cwd }))
    const named = head ? { names: head.names, prompt: head.prompt } : null
    resumedNames.set(s.sessionId, named)
    return named
  }

  function agentOf({ session: raw, viewer }: Paired, panes: Map<string, Pane>, seen: Map<string, number>, stopped: Map<string, Set<string>>, hostIds: Map<string, string>, hostPrompts: Map<string, string>, at: number, byFiles: boolean): Agent {
    const hostId = raw.jobId ? undefined : hostIds.get(raw.sessionId)
    const s = hostId ? { ...raw, jobId: hostId, kind: 'bg' } : raw
    const t = quiet.withQuiet(transcripts.read(s), s.sessionId)
    const launched = t.startPrompt ? '' : launchPrompt(claudeDir, s.jobId) || hostPrompts.get(s.jobId ?? '') || ''
    const subs = s.status === 'waiting' || (s.status === 'busy' && t.own.isOver) ? transcripts.subagents(s) : []
    const pane = paneOf(viewer ?? s, panes)
    if (pane?.looked) {
      if (!readOnly) review(REVIEWED, s.sessionId)
      seen.set(s.sessionId, at)
    }
    const files = byFiles ? (checker?.get(s.sessionId) ?? null) : null
    return classify({ session: s, t, launched, resumed: resumedOf(s, t), recorded: roles(s.jobId), subs, pane, reviewedAt: seen.get(s.sessionId) ?? 0, review: files, alive, stopped: stopped.get(s.sessionId), now: at })
  }

  function refreshStopped(list: readonly Session[], live: Set<string>, at: number): void {
    if (listing || (at - lookedAt < LOOK_MS && at - jobsAt < JOBS_SCAN_MS)) return
    lookedAt = at
    listing = lookAtJobs(list, live, at)
      .catch(err => {
        changes.failed(passed())
        warnOnce(log, 'agent list unreadable', err, { cmd: [CLAUDE, ...LIST_JOBS] })
      })
      .finally(() => {
        listing = null
      })
  }

  async function lookAtJobs(list: readonly Session[], live: Set<string>, at: number): Promise<void> {
    const changed = await changes.look(list, at)
    if (!changed && at - jobsAt < JOBS_SCAN_MS) return
    jobsAt = at
    const [text, hosted] = await Promise.all([changed ? listJobs() : null, host.listJobs()])
    if (changed) takeList(changed, text)
    showJobs(hosted, live)
  }

  let legacy: Job[] | null = null
  const waitedForJobs = (): boolean => jobsKnown || passed() - startedAt >= JOBS_WAIT_MS

  function takeList(look: JobLook, text: string | null): void {
    if (text === null) {
      changes.failed(passed())
      return
    }
    try {
      const all = allJobs(JSON.parse(text))
      if (!all) throw new Error('not a list')
      changes.listed(look, all)
      legacy = place(all)
    } catch (err) {
      changes.failed(passed())
      warnOnce(log, 'agent list unreadable', err, { cmd: [CLAUDE, ...LIST_JOBS] })
    }
  }

  function showJobs(hosted: { ok: true; jobs: Job[] } | { ok: false; err: string }, live: Set<string>): void {
    if (!isClaudeHere()) legacy ??= []
    if (!hosted.ok) {
      warnOnce(log, 'hosted jobs unreadable', new Error(hosted.err), { dir: jobsDir })
      return
    }
    const all = mergeJobs(hosted.jobs, legacy ?? [])
    const jobs = all.filter(j => !isFinished(j))
    jobsKnown = legacy !== null
    try {
      if (waitedForJobs()) onJobs?.(all)
    } catch (err) {
      warnOnce(log, 'history not recorded', err, {})
    }
    const keys = new Set<string>()
    const at = now()
    stopped = stoppedJobs(jobs, live, at).flatMap(j => {
      const key = `${j.id}\0${j.sessionId}\0${j.state}`
      keys.add(key)
      let agent = stoppedCache.get(key)
      if (!agent) stoppedCache.set(key, (agent = stoppedAgent(join(claudeDir, 'projects'), j, roles(j.id))))
      return shown(j, agent.since, at) ? [agent] : []
    })
    for (const key of stoppedCache.keys()) if (!keys.has(key)) stoppedCache.delete(key)
    if (!readOnly && !stopping && settings()['hub.restartStopped']) restartStopped(stopped)
  }

  const restartAt = ({ cwd, jobId }: Agent) => respawnIn(cwd, jobId!, () => restartJob(jobId!))

  async function restartAgain(a: Agent): Promise<AgainResult> {
    const r = await restartAt(a)
    const untrusted = r.ok ? null : holdRestart(a, r.err, true, () => restartAgain(a))
    return { isOk: r.ok, message: r.ok ? t('hub.notes.restarted', { title: a.title }) : (untrusted ?? t('hub.notes.restartFailed', { title: a.title, err: r.err })) }
  }

  const wouldStartOver = ({ id, cwd, coder }: Agent): boolean => Boolean(coder) && findTranscript(join(claudeDir, 'projects'), { sessionId: id, cwd, coder }) === null

  function restartStopped(agents: Agent[]): void {
    for (const a of agents.filter(x => !watches(x) && !wouldStartOver(x))) {
      try {
        if (!claimRestart(RESTARTED, a.jobId!)) continue
      } catch (err) {
        warnOnce(log, 'restart not marked', err, { path: join(RESTARTED, a.jobId!) })
        continue
      }
      const started = now()
      log.info('agent restarting', { id: a.jobId, title: a.title })
      restartAt(a)
        .then(r => {
          const fields = { id: a.jobId, ms: now() - started }
          if (r.ok) log.info('agent restarted', fields)
          else {
            log.error('agent not restarted', { ...fields, err: r.err })
            holdRestart(a, r.err, true, () => restartAgain(a))
          }
        })
        .catch(err => log.error('agent not restarted', { id: a.jobId, err }))
    }
  }

  function refreshProcs(agents: Agent[], at: number): void {
    const wanted = agents.some(a => a.monitors.some(m => !m.ended))
    if (!wanted) procs = null
    else if (passed() - scannedAt > PROC_SCAN_MS) {
      procs = scanProcs()
      procsAt = at
      scannedAt = passed()
    }
  }

  function followed(job: HostJob, s: Session): HostJob {
    const worktreePath = repoOf(s.cwd).worktree ? s.cwd : undefined
    if (job.hasStarted && job.sessionId === s.sessionId && job.worktreePath === worktreePath) return job
    const patch = { sessionId: s.sessionId, worktreePath, hasStarted: true }
    if (!readOnly) {
      if (job.sessionId !== s.sessionId) log.info('hosted agent changed session', { id: job.id, from: job.sessionId, to: s.sessionId })
      updateHostJob(jobsDir, job.id, patch, log)
    }
    return { ...job, ...patch }
  }

  function starting(job: HostJob, pid: number, at: number): Session {
    const since = unseenSince.get(job.id) ?? { at, from: passed() }
    unseenSince.set(job.id, since)
    const isAsking = !isHooked(job.coder) && passed() - since.from >= STARTS_IN_MS
    return {
      sessionId: job.sessionId,
      pid,
      cwd: job.worktreePath || job.cwd,
      kind: 'bg',
      jobId: job.id,
      isStarting: true,
      ...(isHooked(job.coder) ? { coder: job.coder } : {}),
      status: isAsking ? SessionStatus.Waiting : SessionStatus.Busy,
      ...(isAsking ? { waitingFor: t('agents.cmd.startQuestion') } : {}),
      startedAt: job.startedAt,
      statusUpdatedAt: isAsking ? since.at + STARTS_IN_MS : job.startedAt,
      name: (job.nameSource && job.name) || promptTitle(job.prompt) || job.name,
      nameSource: 'user',
    }
  }

  async function withHosted(list: Session[], at: number): Promise<{ list: Session[]; hosted: HostJob[] }> {
    const jobs = listHostJobs(jobsDir, log).filter(j => j.endedAt === undefined)
    const bySession = new Map(list.map(s => [s.sessionId, s]))
    const byPid = new Map(list.map(s => [s.pid, s]))
    const panes = jobs.some(j => !bySession.has(j.sessionId)) ? await host.panes() : new Map<string, never>()
    const added: Session[] = []
    const unseen = new Set<string>()
    const hosted = jobs.map(job => {
      const pane = panes.get(job.id)
      const pid = pane && !pane.dead ? pane.pid : 0
      const session = bySession.get(job.sessionId) ?? (pid ? byPid.get(pid) : undefined)
      if (session) return followed(job, session)
      if (pid) {
        unseen.add(job.id)
        added.push(starting(job, pid, at))
      }
      return job
    })
    for (const id of unseenSince.keys()) if (!unseen.has(id)) unseenSince.delete(id)
    return { list: [...list, ...added], hosted }
  }

  const keyOf = (s: Session, hostIds: ReadonlyMap<string, string>): string => s.jobId ?? hostIds.get(s.sessionId) ?? `${s.pid}:${s.procStart ?? ''}`
  const withFormer = (a: Agent, former: readonly string[] = []): Agent => (former.length ? { ...a, formerIds: former } : a)

  const sightings = (list: readonly Session[], hostIds: ReadonlyMap<string, string>): Sighting[] => [
    ...list.filter(s => !isHeadless(s)).map(s => ({ key: keyOf(s, hostIds), id: s.sessionId })),
    ...stopped.flatMap(a => (a.jobId ? [{ key: a.jobId, id: a.id }] : [])),
  ]

  async function tick() {
    const at = now()
    const own = sessions(SESSIONS)
    const { list, hosted } = await withHosted(rightStarts([...own, ...hookedSessions(HOOKED, own)]), at)
    const hostIds = new Map(hosted.map(j => [j.sessionId, j.id]))
    const former = readOnly ? new Map<string, readonly string[]>() : formerOf(sightings(list, hostIds), passed(), jobsKnown)
    const formerIds = [...former.values()].flat()
    if (!readOnly && waitedForJobs()) {
      if (!jobsKnown) warnOnce(log, 'orphan sweep without the job list', new Error('no list of background jobs yet'), { ms: passed() - startedAt })
      orphans.sweep(new Set([...list.map(s => s.sessionId), ...stopped.map(a => a.id), ...formerIds]), at, jobsKnown).catch(err => log.error('orphan sweep failed', { err }))
    }
    const listed = await panes()
    marks = listed.marks
    if (listed.server) tabServer = listed.server
    const pairs = pairParked(list)
    const live = new Set(pairs.map(p => p.session.sessionId))
    const seen = reviewed(live, formerIds, at)
    const stoppedMonitors = stoppedTasks(STOPPED)
    const byFiles = Boolean(checker) && settings()['hub.doneUntil'] === 'reviewed'
    const hostPrompts = new Map(hosted.map(j => [j.id, j.prompt || j.name || '']))
    const agents = pairs.flatMap(p => {
      if (isHeadless(p.session)) return []
      try {
        return [withFormer(agentOf(p, listed.panes, seen, stoppedMonitors, hostIds, hostPrompts, at, byFiles), former.get(keyOf(p.session, hostIds)))]
      } catch (err) {
        warnOnce(log, 'session not read', err, { id: p.session.sessionId })
        return []
      }
    })
    checker?.refresh(byFiles ? toReview(agents) : [], at)
    refreshStopped(list, live, passed())
    agents.push(...stopped.filter(a => !live.has(a.id)).map(a => withFormer(a, former.get(a.jobId ?? ''))))
    transcripts.keep(live)
    quiet.keep(live)
    for (const id of resumedNames.keys()) if (!live.has(id)) resumedNames.delete(id)
    refreshProcs(agents, at)
    return oneEach(agents)
  }

  function hand(agents: Agent[]) {
    const body = JSON.stringify([tabServer, waitedForJobs(), agents])
    if (body === last) return
    last = body
    onState?.({ at: now(), agents, tabServer, isListed: waitedForJobs() })
  }

  async function step() {
    const agents = await tick()
    hand(agents)
    onStep?.(now())
    marking = runEach(tabMarkArgs(agents, marks), () => stopping)
    await marking
    return agents
  }

  async function clearTabs() {
    await Promise.allSettled([marking])
    await runEach(tabMarkArgs([], (await panes()).marks))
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
      scannedAt = passed()
    },
    jobsListed: async () => {
      await listing
    },
    lastSaid: a => lastSaid(transcripts.read({ sessionId: a.id, cwd: a.cwd, coder: a.coder }), now()),
  }
}
