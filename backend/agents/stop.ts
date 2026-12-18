import { type Fields, Level, errCode, errorMessage } from '../core/log.ts'
import { t } from '../core/text.ts'
import { type Agent, type Monitor, monitorProcess } from './classify.ts'
import type { Proc } from '../core/procfs.ts'

export type StopWorld = {
  processes: () => Proc[]
  kill: (pid: number, signal: NodeJS.Signals) => unknown
  markStopped: (sessionId: string, task: string, command: string) => void
}

export type StopTarget = Pick<Monitor, 'task' | 'command'> & { agent: Pick<Agent, 'id' | 'pid'> }

export type StopResult =
  | { ok: true; pid: number; group: boolean; unreadable?: unknown }
  | { ok: false; reason: 'no process'; unreadable?: unknown }
  | { ok: false; reason: 'kill failed'; pid: number; err: unknown; unreadable?: unknown }

export function stopMonitor(m: StopTarget, w: StopWorld): StopResult {
  let p: Proc | null = null
  let unreadable: unknown
  try {
    p = monitorProcess(w.processes(), m.agent.pid, m.command)
  } catch (err) {
    unreadable = err
  }
  const why = unreadable === undefined ? {} : { unreadable }
  if (!p) return { ok: false, reason: 'no process', ...why }
  try {
    w.kill(p.pgid === p.pid ? -p.pid : p.pid, 'SIGTERM')
    w.markStopped(m.agent.id, m.task, m.command)
    return { ok: true, pid: p.pid, group: p.pgid === p.pid, ...why }
  } catch (err) {
    return { ok: false, reason: 'kill failed', pid: p.pid, err, ...why }
  }
}

export const StopTone = { Ok: 'ok', Gone: 'gone', Failed: 'failed' } as const
export type StopTone = (typeof StopTone)[keyof typeof StopTone]
export type StopTold = { tone: StopTone; text: string; level: 'info' | 'error'; message: string; fields: Fields }
export function describeStop(r: StopResult, m: Pick<StopTarget, 'task' | 'agent'>, words: { name: string; title: string }): StopTold {
  const ids = { id: m.agent.id, task: m.task }
  if (r.ok) return { tone: StopTone.Ok, text: t('hub.notes.monitorStopped', words), level: Level.Info, message: 'monitor stopped', fields: { ...ids, ok: true, pid: r.pid, group: r.group } }
  if (r.reason === 'no process') return { tone: StopTone.Gone, text: t('hub.notes.monitorNoProcess', words), level: Level.Info, message: 'monitor stopped', fields: { ...ids, ok: false, reason: 'no process' } }
  const err = String(errCode(r.err) ?? errorMessage(r.err))
  return { tone: StopTone.Failed, text: t('hub.notes.monitorStopFailed', { ...words, err }), level: Level.Error, message: 'monitor not stopped', fields: { ...ids, pid: r.pid, err: errorMessage(r.err) } }
}
