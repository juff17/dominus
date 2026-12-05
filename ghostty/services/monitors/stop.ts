// Stops a running monitor: ends its process group so the session and its
// other monitors keep running, and leaves a mark for the re-armed watcher.

import type { Agent } from '../../agents/classify.ts'
import { monitorsOf } from '../../agents/board.ts'
import { type StopWorld, describeStop, stopMonitor as stopMonitorProcess } from '../../agents/stop.ts'
import type { Logger } from '../../core/log.ts'
import { clean } from '../../core/plain.ts'
import { t } from '../../core/text.ts'
import { type Check, type Result, bad, info, ok, warn } from '../result.ts'

export type Monitored = ReturnType<typeof monitorsOf<Agent>>[number]
export type StopMonitorWorld = StopWorld & { agents(): readonly Agent[]; log: Pick<Logger, 'debug' | 'info' | 'warn' | 'error'> }

const monitorWords = (m: Monitored) => ({ name: clean(m.description), title: m.agent.title })

/** Checks whether a monitor can be stopped and returns the confirmation prompt. */
export function stopMonitorCheck(m: Monitored): Check {
  if (m.state === 'ended') return { refuse: t('hub.notes.monitorEnded', monitorWords(m)) }
  return { question: t('hub.notes.stopMonitorAsk', monitorWords(m)) }
}

/** Stops only this monitor's process group, leaving its agent and other monitors running. */
export async function stopMonitor(m: Monitored, w: StopMonitorWorld): Promise<Result> {
  const words = monitorWords(m)
  const now = monitorsOf(w.agents()).find(x => x.key === m.key) ?? m
  if (now.state === 'ended') {
    w.log.info('monitor stopped', { id: m.agent.id, task: m.task, ok: false, reason: 'ended' })
    return info(t('hub.notes.monitorEnded', words), 'ended')
  }
  const r = stopMonitorProcess(now, w)
  if (r.unreadable !== undefined) w.log.warn('processes unreadable', { err: r.unreadable })
  const told = describeStop(r, now, words)
  w.log[told.level](told.message, told.fields)
  return told.tone === 'ok' ? ok(told.text) : told.tone === 'gone' ? warn(told.text) : bad(told.text)
}
