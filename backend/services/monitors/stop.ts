import { type Agent, MonitorState } from '../../agents/classify.ts'
import { monitorsOf } from '../../agents/board.ts'
import { SESSION_WATCH } from '../../agents/coders/coder.ts'
import { StopTone, type StopWorld, describeStop, stopMonitor as stopMonitorProcess } from '../../agents/stop.ts'
import type { Logger } from '../../core/log.ts'
import { clean } from '../../core/plain.ts'
import { t } from '../../core/text.ts'
import { type Check, type Result, bad, info, ok, warn } from '../result.ts'

export type Monitored = ReturnType<typeof monitorsOf<Agent>>[number]
export type StopMonitorWorld = StopWorld & { agents(): readonly Agent[]; close: (a: Agent) => Promise<Result>; log: Pick<Logger, 'debug' | 'info' | 'warn' | 'error'> }

const monitorWords = (m: Monitored) => ({ name: clean(m.description), title: m.agent.title })

export function stopMonitorCheck(m: Monitored): Check {
  if (m.state === MonitorState.Ended) return { refuse: t('hub.notes.monitorEnded', monitorWords(m)) }
  return { question: t('hub.notes.stopMonitorAsk', monitorWords(m)) }
}

async function stopSession(m: Monitored, w: StopMonitorWorld): Promise<Result> {
  if (!m.agent.jobId) {
    w.log.info('monitor stopped', { id: m.agent.id, task: m.task, ok: false, reason: 'not hosted' })
    return warn(t('hub.notes.monitorElsewhere', monitorWords(m)))
  }
  const r = await w.close(m.agent)
  if (r.isOk) w.markStopped(m.agent.id, m.task, m.command)
  w.log.info('monitor stopped', { id: m.agent.id, task: m.task, ok: r.isOk, job: m.agent.jobId })
  return r
}

export async function stopMonitor(m: Monitored, w: StopMonitorWorld): Promise<Result> {
  const words = monitorWords(m)
  const now = monitorsOf(w.agents()).find(x => x.key === m.key) ?? m
  if (now.state === MonitorState.Ended) {
    w.log.info('monitor stopped', { id: m.agent.id, task: m.task, ok: false, reason: 'ended' })
    return info(t('hub.notes.monitorEnded', words), 'ended')
  }
  if (now.task === SESSION_WATCH) return stopSession(now, w)
  const r = stopMonitorProcess(now, w)
  if (r.unreadable !== undefined) w.log.warn('processes unreadable', { err: r.unreadable })
  const told = describeStop(r, now, words)
  w.log[told.level](told.message, told.fields)
  return told.tone === StopTone.Ok ? ok(told.text) : told.tone === StopTone.Gone ? warn(told.text) : bad(told.text)
}
