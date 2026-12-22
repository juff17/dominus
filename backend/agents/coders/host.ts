import type { Logger } from '../../core/log.ts'
import type { RunResult } from '../../core/proc.ts'
import { type Tmux, noServer } from '../../core/tmux.ts'
import type { Job } from '../stopped.ts'
import { CoderId } from './coder.ts'
import { type HostJob, listHostJobs, newJobId, newSessionId, readHostJob, removeHostJob, saveHostJob, splitClaudeArgv, updateHostJob, writeJobScript } from './jobs.ts'

const HOST_PANE_FORMAT = '#{session_name}\t#{pane_id}\t#{pane_pid}\t#{pane_dead}\t#{pane_dead_status}\t#{pane_current_path}'
const CLIENT_SIZE = ['-x', '160', '-y', '50']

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
  coder?: CoderId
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

export function createHost({ dir, tmux, log, now = Date.now }: { dir: string; tmux: Tmux; log: Pick<Logger, 'info' | 'warn' | 'error' | 'debug'>; now?: () => number }): Host {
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

  async function start(spec: HostStartSpec): Promise<{ ok: true; job: HostJob } | { ok: false; err: string }> {
    const split = splitClaudeArgv(spec.argv)
    const id = newJobId()
    const sessionId = split.sessionId ?? newSessionId()
    const job: HostJob = {
      id,
      coder: spec.coder ?? CoderId.Claude,
      sessionId,
      cwd: spec.cwd,
      name: spec.name || split.name || '',
      ...(split.name ? { nameSource: 'user' } : {}),
      program: spec.program,
      args: split.args,
      ...(split.prompt !== undefined ? { prompt: split.prompt } : {}),
      ...(split.rules !== undefined ? { rules: split.rules } : {}),
      ...(split.settings !== undefined ? { settings: split.settings } : {}),
      startedAt: spec.now ?? now(),
      ...(spec.worktreePath ? { worktreePath: spec.worktreePath } : {}),
      ...(spec.worktreeBranch ? { worktreeBranch: spec.worktreeBranch } : {}),
    }
    const script = writeJobScript(dir, job, Boolean(split.sessionId), true)
    try {
      saveHostJob(dir, job)
    } catch (err) {
      removeHostJob(dir, id)
      return { ok: false, err: err instanceof Error ? err.message : String(err) }
    }
    const made = await tmux('-f', '/dev/null', 'new-session', '-d', '-s', id, ...CLIENT_SIZE, '-c', spec.cwd, '--', '/bin/sh', script, ';', 'set-option', '-t', `${id}:`, 'remain-on-exit', 'on', ';', 'set-option', '-t', id, 'destroy-unattached', 'off', ';', 'set-option', '-t', id, 'status', 'off')
    if (!made.ok) {
      removeHostJob(dir, id)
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
      const { state, live: isLive } = jobStateOf(current, p)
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
      })
    }
    return { ok: true, jobs }
  }

  async function stop(jobId: string): Promise<RunResult> {
    const r = await tmux('kill-session', '-t', jobId)
    if (!isGone(r)) return r
    if (!updateHostJob(dir, jobId, { stoppedByUser: true, endedAt: now() }, log)) {
      log.warn('hosted job record missing on stop', { id: jobId })
    }
    return r.ok ? r : okResult()
  }

  async function restart(jobId: string): Promise<RunResult> {
    const job = readHostJob(dir, jobId, log)
    if (!job) return { ok: false, out: '', err: `no hosted job ${jobId}`, exit: 1 }
    const listed = await listPanesRaw()
    if (!listed.ok) return { ok: false, out: '', err: listed.err || 'tmux list-panes failed', exit: 1 }
    const script = writeJobScript(dir, job, true, false)
    const existing = listed.panes.get(jobId)
    const r = existing
      ? await tmux('respawn-pane', '-k', '-t', `${jobId}:`, '--', '/bin/sh', script)
      : await tmux('-f', '/dev/null', 'new-session', '-d', '-s', jobId, ...CLIENT_SIZE, '-c', job.worktreePath || job.cwd, '--', '/bin/sh', script, ';', 'set-option', '-t', `${jobId}:`, 'remain-on-exit', 'on', ';', 'set-option', '-t', jobId, 'destroy-unattached', 'off', ';', 'set-option', '-t', jobId, 'status', 'off')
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

  async function send(jobId: string, text: string): Promise<RunResult> {
    const typed = await tmux('send-keys', '-t', `${jobId}:`, '-l', '--', text)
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
    send,
    answer: (jobId, key) => tmux('send-keys', '-t', `${jobId}:`, key),
    capture: jobId => tmux('capture-pane', '-p', '-t', `${jobId}:`),
    panes,
  }
}

export function mergeJobs(hosted: readonly Job[], legacy: readonly Job[]): Job[] {
  const seen = new Set(hosted.map(j => j.id))
  return [...hosted, ...legacy.filter(j => !seen.has(j.id))]
}
