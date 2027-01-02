import { join } from 'node:path'
import type { Logger } from '../../core/log.ts'
import { CLAUDE_DIR } from '../../core/paths.ts'
import type { RunResult } from '../../core/proc.ts'
import { isJustNow } from '../../core/steady.ts'
import { type Tmux, noServer } from '../../core/tmux.ts'
import { type Job, isFinished } from '../stopped.ts'
import { findTranscript } from '../tail.ts'
import type { CoderId, HookedId } from './coder.ts'
import { isHooked } from './hooked.ts'
import { type HostJob, listHostJobs, newJobId, newSessionId, readHostJob, removeHostJob, saveHostJob, splitClaudeArgv, updateHostJob, writeJobScript } from './jobs.ts'

const HOST_PANE_FORMAT = '#{session_name}\t#{pane_id}\t#{pane_pid}\t#{pane_dead}\t#{pane_dead_status}\t#{pane_current_path}'
const CLIENT_SIZE = ['-x', '160', '-y', '50']
const SERVER_SETUP = [
  ['set-option', '-g', 'prefix', 'None'],
  ['set-option', '-g', 'prefix2', 'None'],
  ['set-option', '-g', 'mouse', 'on'],
  ['set-option', '-g', 'focus-events', 'on'],
  ['set-option', '-s', 'extended-keys', 'on'],
  ['set-option', '-s', 'set-clipboard', 'on'],
  ['set-option', '-s', 'terminal-features[90]', 'xterm*:RGB:extkeys:clipboard:hyperlinks:usstyle:focus:sync'],
  ['unbind-key', '-n', 'MouseDown3Pane'],
  ['unbind-key', '-n', 'M-MouseDown3Pane'],
]
const STARTING_MS = 30_000
const ENDED_KEEP_MS = 14 * 24 * 3600_000

const newSession = (id: string, cwd: string, script: string): string[] => [
  '-f', '/dev/null', 'new-session', '-d', '-s', id, ...CLIENT_SIZE, '-c', cwd, '--', '/bin/sh', script,
  ...[['set-option', '-t', `${id}:`, 'remain-on-exit', 'on'], ['set-option', '-t', id, 'destroy-unattached', 'off'], ['set-option', '-t', id, 'status', 'off'], ...SERVER_SETUP].flatMap(c => [';', ...c]),
]

type HostPane = {
  jobId: string
  pane: string
  pid: number
  dead: boolean
  exitCode: number | null
  cwd: string
}

export function parseHostPanes(text: string | null): Map<string, HostPane> {
  const panes = new Map<string, HostPane>()
  for (const line of (text ?? '').split('\n')) {
    const [session, pane, pid, dead, exitStatus, cwd] = line.split('\t')
    if (!session || !pane) continue
    const exitNum = exitStatus !== undefined && exitStatus !== '' && /^-?\d+$/.test(exitStatus) ? Number(exitStatus) : null
    panes.set(session, {
      jobId: session,
      pane,
      pid: Number(pid) || 0,
      dead: dead === '1',
      exitCode: exitNum,
      cwd: cwd ?? '',
    })
  }
  return panes
}

type HostStartSpec = {
  cwd: string
  program: string
  argv: readonly string[]
  name: string
  coder: CoderId
  now?: number
  worktreePath?: string
  worktreeBranch?: string
}

export type Host = {
  dir: string
  start(spec: HostStartSpec): Promise<{ ok: true; job: HostJob } | { ok: false; err: string }>
  listJobs(): Promise<{ ok: true; jobs: Job[] } | { ok: false; err: string }>
  stop(jobId: string): Promise<RunResult>
  restart(jobId: string): Promise<RunResult>
  remove(jobId: string): Promise<RunResult>
  has(jobId: string): boolean
  type(jobId: string, text: string): Promise<RunResult>
  send(jobId: string, text: string): Promise<RunResult>
  answer(jobId: string, key: string): Promise<RunResult>
  capture(jobId: string): Promise<RunResult>
  panes(): Promise<Map<string, HostPane>>
}

const okResult = (out = ''): RunResult => ({ ok: true, out, err: '', exit: 0 })

export function jobStateOf(job: HostJob, pane: HostPane | undefined): { state: string; live: boolean } {
  if (pane && !pane.dead) return { state: 'running', live: true }
  if (job.stoppedByUser) return { state: 'stopped', live: false }
  const exit = pane?.dead ? pane.exitCode : job.exitCode
  if (exit === 0) return { state: 'done', live: false }
  return { state: 'failed', live: false }
}

const hookedOf = (job: HostJob): { coder?: HookedId } => (isHooked(job.coder) ? { coder: job.coder } : {})

type HostWorld = { dir: string; tmux: Tmux; log: Pick<Logger, 'info' | 'warn' | 'error' | 'debug'>; now?: () => number; projects?: string }

export function createHost({ dir, tmux, log, now = Date.now, projects = join(CLAUDE_DIR, 'projects') }: HostWorld): Host {
  const isGone = (r: RunResult): boolean => r.ok || noServer(r.err) || /can't find session/.test(r.err)

  async function listPanesRaw(): Promise<{ ok: true; panes: Map<string, HostPane> } | { ok: false; err: string }> {
    const r = await tmux('list-panes', '-a', '-F', HOST_PANE_FORMAT)
    if (isGone(r) && !r.ok) return { ok: true, panes: new Map() }
    if (!r.ok) return { ok: false, err: r.err }
    return { ok: true, panes: parseHostPanes(r.out) }
  }

  async function panes(): Promise<Map<string, HostPane>> {
    const r = await listPanesRaw()
    return r.ok ? r.panes : new Map()
  }

  async function endedJobOf(session: string, coder: CoderId): Promise<{ ok: true; job?: HostJob } | { ok: false; err: string }> {
    const had = listHostJobs(dir, log)
      .filter(j => j.coder === coder && (j.sessionId === session || j.id === session))
      .sort((a, b) => b.startedAt - a.startedAt)[0]
    if (!had) return { ok: true }
    const listed = await listPanesRaw()
    if (!listed.ok) return listed
    const pane = listed.panes.get(had.id)
    if (!pane) return { ok: true, job: had }
    if (!pane.dead) return { ok: false, err: `session ${had.sessionId} is already running` }
    const killed = await tmux('kill-session', '-t', had.id)
    return isGone(killed) ? { ok: true, job: had } : { ok: false, err: killed.err }
  }

  async function start(spec: HostStartSpec): Promise<{ ok: true; job: HostJob } | { ok: false; err: string }> {
    const split = splitClaudeArgv(spec.argv)
    const { coder } = spec
    const ended = split.sessionId ? await endedJobOf(split.sessionId, coder) : { ok: true as const, job: undefined }
    if (!ended.ok) return ended
    const had = ended.job
    const id = had?.id ?? newJobId()
    const sessionId = had?.sessionId ?? split.sessionId ?? newSessionId()
    const args = split.args.length || !had ? split.args : had.args
    const rules = split.rules ?? had?.rules
    const settings = split.settings ?? had?.settings
    const undo = () => (had ? saveHostJob(dir, had) : removeHostJob(dir, id))
    const job: HostJob = {
      id,
      coder,
      sessionId,
      cwd: spec.cwd,
      name: spec.name || split.name || '',
      ...(split.name ? { nameSource: 'user' } : {}),
      program: spec.program,
      args,
      ...(split.prompt !== undefined ? { prompt: split.prompt } : {}),
      ...(rules !== undefined ? { rules } : {}),
      ...(settings !== undefined ? { settings } : {}),
      startedAt: spec.now ?? now(),
      ...(spec.worktreePath ? { worktreePath: spec.worktreePath } : {}),
      ...(spec.worktreeBranch ? { worktreeBranch: spec.worktreeBranch } : {}),
    }
    const script = writeJobScript(dir, job, Boolean(split.sessionId), true)
    try {
      saveHostJob(dir, job)
    } catch (err) {
      undo()
      return { ok: false, err: err instanceof Error ? err.message : String(err) }
    }
    const made = await tmux(...newSession(id, spec.cwd, script))
    if (!made.ok) {
      undo()
      return { ok: false, err: made.err || 'tmux new-session failed' }
    }
    log.info('hosted agent started', { id, session: sessionId, coder: job.coder, cwd: job.cwd })
    return { ok: true, job }
  }

  async function listJobs(): Promise<{ ok: true; jobs: Job[] } | { ok: false; err: string }> {
    const records = listHostJobs(dir, log)
    if (!records.length) return { ok: true, jobs: [] }
    const listed = await listPanesRaw()
    if (!listed.ok) return { ok: false, err: listed.err }
    const live = listed.panes
    const jobs: Job[] = []
    for (const r of records) {
      const p = live.get(r.id)
      let current = r
      if (p?.dead && r.exitCode === undefined) {
        const fresh = readHostJob(dir, r.id, log)
        if (fresh && fresh.startedAt === r.startedAt && fresh.exitCode === undefined) {
          current = updateHostJob(dir, r.id, { exitCode: p.exitCode, endedAt: now() }, log) ?? fresh
        } else if (fresh) {
          current = fresh
        }
      }
      if (p && !p.dead && r.endedAt !== undefined) current = updateHostJob(dir, r.id, { endedAt: undefined, exitCode: undefined }, log) ?? r
      if (!p && r.endedAt === undefined && !isJustNow(r.startedAt, STARTING_MS, now())) current = updateHostJob(dir, r.id, { endedAt: now() }, log) ?? r
      const { state, live: isLive } = jobStateOf(current, p)
      if (!isLive && current.endedAt !== undefined && now() - current.endedAt > ENDED_KEEP_MS) {
        const gone = await remove(current.id)
        if (gone.ok) log.info('ended job removed', { id: current.id, session: current.sessionId })
        else log.warn('ended job not removed', { id: current.id, err: gone.err })
        continue
      }
      jobs.push({
        id: current.id,
        sessionId: current.sessionId,
        name: current.name,
        nameSource: current.nameSource ?? '',
        cwd: current.worktreePath || current.cwd,
        branch: current.worktreeBranch ?? '',
        startedAt: current.startedAt,
        live: isLive,
        state,
        ...(!isLive && current.endedAt !== undefined ? { endedAt: current.endedAt } : {}),
        ...hookedOf(current),
      })
    }
    return { ok: true, jobs }
  }

  async function stop(jobId: string): Promise<RunResult> {
    const had = readHostJob(dir, jobId, log)
    if (had) updateHostJob(dir, jobId, { stoppedByUser: true }, log)
    else log.warn('hosted job record missing on stop', { id: jobId })
    const r = await tmux('kill-session', '-t', jobId)
    if (!isGone(r)) {
      if (had) updateHostJob(dir, jobId, { stoppedByUser: had.stoppedByUser }, log)
      return r
    }
    if (had) updateHostJob(dir, jobId, { stoppedByUser: true, endedAt: now() }, log)
    return r.ok ? r : okResult()
  }

  async function restart(jobId: string): Promise<RunResult> {
    const job = readHostJob(dir, jobId, log)
    if (!job) return { ok: false, out: '', err: `no hosted job ${jobId}`, exit: 1 }
    const listed = await listPanesRaw()
    if (!listed.ok) return { ok: false, out: '', err: listed.err || 'tmux list-panes failed', exit: 1 }
    const hasConversation = findTranscript(projects, { sessionId: job.sessionId, cwd: job.worktreePath || job.cwd, ...hookedOf(job) }) !== null
    const script = writeJobScript(dir, job, hasConversation, !hasConversation && !job.hasStarted)
    const existing = listed.panes.get(jobId)
    const r = existing
      ? await tmux('respawn-pane', '-k', '-t', `${jobId}:`, '--', '/bin/sh', script)
      : await tmux(...newSession(jobId, job.cwd, script))
    if (r.ok) {
      if (!updateHostJob(dir, jobId, { stoppedByUser: false, endedAt: undefined, exitCode: undefined }, log)) {
        log.warn('hosted job record missing on restart', { id: jobId })
      }
      log.info('hosted agent restarted', { id: jobId, session: job.sessionId })
    }
    return r
  }

  async function remove(jobId: string): Promise<RunResult> {
    const r = await tmux('kill-session', '-t', jobId)
    if (!isGone(r)) return r
    removeHostJob(dir, jobId)
    return r.ok ? r : okResult()
  }

  const leaveScroll = (jobId: string): Promise<RunResult> => tmux('if-shell', '-F', '-t', `${jobId}:`, '#{pane_in_mode}', `send-keys -t ${jobId}: -X cancel`)

  async function type(jobId: string, text: string): Promise<RunResult> {
    await leaveScroll(jobId)
    return tmux('send-keys', '-t', `${jobId}:`, '-l', '--', text)
  }

  async function send(jobId: string, text: string): Promise<RunResult> {
    const typed = await type(jobId, text)
    if (!typed.ok) return typed
    return tmux('send-keys', '-t', `${jobId}:`, 'Enter')
  }

  return {
    dir,
    start,
    listJobs,
    stop,
    restart,
    remove,
    has: jobId => readHostJob(dir, jobId, log) !== null,
    type,
    send,
    answer: async (jobId, key) => {
      await leaveScroll(jobId)
      return tmux('send-keys', '-t', `${jobId}:`, key)
    },
    capture: jobId => tmux('capture-pane', '-e', '-p', '-t', `${jobId}:`),
    panes,
  }
}

export function mergeJobs(hosted: readonly Job[], legacy: readonly Job[]): Job[] {
  const ids = new Set(hosted.map(j => j.id))
  const isLater = (j: Job, h: Job): boolean => !h.live && (j.live || (!isFinished(j) && j.startedAt > h.startedAt))
  const kept = legacy.filter(j => !ids.has(j.id) && hosted.every(h => h.sessionId !== j.sessionId || isLater(j, h)))
  const taken = new Set(kept.map(j => j.sessionId))
  return [...hosted.filter(h => !taken.has(h.sessionId)), ...kept]
}
