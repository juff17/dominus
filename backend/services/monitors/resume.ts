import { randomUUID } from 'node:crypto'

import { type Agent, MonitorState } from '../../agents/classify.ts'
import type { HookedId } from '../../agents/coders/coder.ts'
import { isHooked } from '../../agents/coders/hooked.ts'
import type { TranscriptMonitor } from '../../agents/transcript.ts'
import { rearm } from '../../core/prompts/monitor.ts'
import { isRecord, rec, readTextFile, str, writeAtomic } from '../../core/json.ts'
import { type Logger, errorMessage, warnOnce } from '../../core/log.ts'
import { readStateFile, writeStateFile } from '../../core/state-file.ts'
import { t } from '../../core/text.ts'

export const GONE_MS = 2 * 60_000
export const REARM_MS = 10 * 60_000
export const RETRY_MS = 60_000
export const MOST_TRIES = 3

export type Watching = { jobId: string; cwd: string; title: string; monitors: string[]; coder?: HookedId; isWaiting?: true }
type Saved = { login: string; sessions: Record<string, Watching> }
type Watched = Pick<Agent, 'id' | 'jobId' | 'cwd' | 'title' | 'monitors' | 'stopped' | 'coder'>

const PLAIN_ID = /^\w[\w-]*$/

const watchingOf = (v: unknown): Watching | null => {
  if (!isRecord(v) || !PLAIN_ID.test(str(v.jobId)) || !str(v.cwd) || !Array.isArray(v.monitors)) return null
  return { jobId: str(v.jobId), cwd: str(v.cwd), title: str(v.title), monitors: v.monitors.filter(m => typeof m === 'string'), ...(isHooked(v.coder) ? { coder: v.coder } : {}), ...(v.isWaiting === true ? { isWaiting: true } : {}) }
}

const parseSaved = (v: unknown): Saved => ({
  login: str(rec(v).login),
  sessions: Object.fromEntries(
    Object.entries(rec(rec(v).sessions)).flatMap(([id, s]) => {
      const w = watchingOf(s)
      return w && PLAIN_ID.test(id) ? [[id, w]] : []
    }),
  ),
})

export function loginId(path: string): string {
  const had = readTextFile(path)?.trim()
  if (had) return had
  const id = randomUUID()
  writeAtomic(path, id)
  return id
}

const FINISHED = /^stopped$|\bstream ended$/

export function wasCutShort(monitors: readonly Pick<TranscriptMonitor, 'description' | 'at' | 'ended'>[]): boolean {
  const latest = new Map([...monitors].sort((a, b) => a.at - b.at).map(m => [m.description, m]))
  return [...latest.values()].some(m => !m.ended || !FINISHED.test(m.ended.reason))
}

export const resumeArgv = (id: string, monitors: readonly string[]): string[] => ['claude', '--bg', '--resume', id, rearm(monitors)]

type ResumeWorld = {
  agents: () => readonly Watched[] | null
  login: string
  isOn: () => boolean
  claim: (jobId: string) => void
  wasCutShort: (id: string, s: Watching) => boolean
  resume: (id: string, s: Watching) => Promise<string>
  note: (title: string, message: string, session: string) => void
  file: string
  now: () => number
  log: Logger
}

export function monitorResumer(w: ResumeWorld): { step: () => Promise<void>; closed: (id: string) => void } {
  const saved = readStateFile({ file: w.file, parse: parseSaved, log: w.log, unreadable: 'running monitors unreadable' })
  const sessions = new Map(Object.entries(saved.sessions))
  const goneSince = new Map<string, number>()
  const resumedAt = new Map<string, number>()
  const failed = new Map<string, { tries: number; at: number }>()
  const closedAt = new Map<string, number>()
  let written = JSON.stringify(saved)
  let busy = false

  function save(): void {
    const next: Saved = { login: w.login, sessions: Object.fromEntries(sessions) }
    const text = JSON.stringify(next)
    if (text === written) return
    try {
      writeStateFile(w.file, next)
      written = text
    } catch (err) {
      warnOnce(w.log, 'running monitors not written', err, { path: w.file })
    }
  }

  function newLogin(): void {
    if (saved.login === w.login) return
    if (sessions.size) w.log.info('monitors stopped by a restart', { n: sessions.size, resume: w.isOn() })
    if (!w.isOn()) sessions.clear()
    for (const [id, s] of sessions) sessions.set(id, { ...s, isWaiting: true })
    save()
  }

  function forget(id: string): void {
    sessions.delete(id)
    goneSince.delete(id)
    resumedAt.delete(id)
    failed.delete(id)
  }

  function track(agents: readonly Watched[]): void {
    const now = w.now()
    const live = new Map(agents.filter(a => a.jobId && !a.stopped).map(a => [a.id, a]))
    for (const [id, at] of closedAt) {
      const a = live.get(id)
      if (!a || a.monitors.some(m => m.startedAt > at)) closedAt.delete(id)
    }
    for (const [id, a] of live) {
      if (closedAt.has(id)) continue
      const since = resumedAt.get(id)
      if (since !== undefined && a.monitors.some(m => m.startedAt >= since)) {
        resumedAt.delete(id)
        w.log.info('monitor resumed', { id, job: a.jobId, ms: now - since })
      }
      const monitors = a.monitors.filter(m => m.state !== MonitorState.Ended).map(m => m.description)
      if (!monitors.length) continue
      goneSince.delete(id)
      sessions.set(id, { jobId: a.jobId as string, cwd: a.cwd, title: a.title, monitors, ...(a.coder ? { coder: a.coder } : {}) })
    }
    for (const [id, s] of sessions) {
      const a = live.get(id)
      if (a?.monitors.some(m => m.state !== MonitorState.Ended)) continue
      if (s.isWaiting && !a) continue
      const since = goneSince.get(id) ?? now
      goneSince.set(id, since)
      const isResumed = resumedAt.has(id)
      if (now - since < (isResumed ? REARM_MS : GONE_MS)) continue
      forget(id)
      if (!isResumed && !s.isWaiting) continue
      w.log.warn('monitor not armed again', { id, job: s.jobId })
      w.note(s.title, t('monitors.notes.notRearmed'), id)
    }
  }

  const isLive = (id: string): boolean => (w.agents() ?? []).some(a => a.id === id && !a.stopped)

  async function resumeOne(id: string, s: Watching): Promise<void> {
    if (!w.wasCutShort(id, s)) {
      w.log.info('monitor already ended', { id, job: s.jobId })
      forget(id)
      return
    }
    if (s.coder) {
      w.log.warn('monitor not resumed', { id, job: s.jobId, coder: s.coder })
      forget(id)
      w.note(s.title, t('monitors.notes.notResumed', { err: t('monitors.notes.agyNotResumed') }), id)
      return
    }
    const started = w.now()
    const err = await w.resume(id, s).catch(errorMessage)
    if (!sessions.has(id)) return
    if (!err) {
      const { isWaiting: _, ...kept } = s
      sessions.set(id, kept)
      resumedAt.set(id, started)
      failed.delete(id)
      return
    }
    const tries = (failed.get(id)?.tries ?? 0) + 1
    failed.set(id, { tries, at: w.now() })
    if (tries < MOST_TRIES) {
      w.log.warn('monitor not resumed', { id, job: s.jobId, tries, err })
      return
    }
    w.log.error('monitor not resumed', { id, job: s.jobId, tries, err })
    forget(id)
    w.note(s.title, t('monitors.notes.notResumed', { err }), id)
  }

  async function step(): Promise<void> {
    const agents = w.agents()
    if (!agents || busy) return
    busy = true
    try {
      track(agents)
      save()
      for (const id of [...sessions.keys()]) {
        const s = sessions.get(id)
        const last = failed.get(id)
        if (!s?.isWaiting || isLive(id) || (last && w.now() - last.at < RETRY_MS)) continue
        await resumeOne(id, s)
        save()
      }
    } finally {
      busy = false
    }
  }

  function closed(id: string): void {
    closedAt.set(id, w.now())
    if (!sessions.has(id)) return
    forget(id)
    save()
    w.log.info('closed monitor forgotten', { id })
  }

  newLogin()
  for (const s of sessions.values()) {
    if (!s.isWaiting) continue
    try {
      w.claim(s.jobId)
    } catch (err) {
      warnOnce(w.log, 'restart not marked', err, { id: s.jobId })
    }
  }
  return { step, closed }
}
