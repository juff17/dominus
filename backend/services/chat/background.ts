import { parseNotification } from '../../agents/transcript.ts'
import { type JsonRecord, maybeNum, rec, str } from '../../core/json.ts'
import type { BackgroundCommand } from './items.ts'

export type Background = Map<string, BackgroundCommand & { until: number }>

type Call = { name: string; about: string; what: string; input: string }

const ENDED = /<status>\w+<\/status>/
const STOPS: ReadonlySet<string> = new Set(['TaskStop', 'KillShell', 'KillBash'])

export function applyBackground(running: Background, call: Call, result: unknown, at: number): boolean {
  const r = rec(result) as JsonRecord
  if (STOPS.has(call.name)) return running.delete(str(r.task_id) || str(r.shell_id))
  const id = call.name === 'Monitor' ? str(r.taskId) : str(r.backgroundTaskId)
  if (!id) return false
  const ms = r.persistent === true ? 0 : (maybeNum(r.timeoutMs) ?? 0)
  const command = call.input.split('\n')[0]
  running.set(id, { id, name: call.about || call.what || command, command, startedAt: at, until: ms ? at + ms : 0 })
  return true
}

export function endBackground(running: Background, said: string): boolean {
  if (!ENDED.test(said)) return false
  return (parseNotification(said)?.ids ?? []).filter(id => running.delete(id)).length > 0
}

export const backgroundNow = (running: Background, since: number, now: number): BackgroundCommand[] =>
  [...running.values()].filter(x => x.startedAt >= since && (!x.until || now < x.until)).map(({ until: _, ...x }) => x)
