// What Running's keys do to the world: going to a monitor's session and
// stopping one.

import { describeStop } from '../../../agents/stop.ts'
import { errorMessage } from '../../../core/log.ts'
import { allRunning } from '../state.ts'
import { type Ctx, log } from '../world.ts'

const rowOf = (c: Ctx, key: string) => allRunning(c.s).find(r => r.key === key) ?? null

export async function openSession(c: Ctx, key: string): Promise<void> {
  const r = rowOf(c, key)
  if (!r) return
  const went = await c.io.go(r.m.agent, c.layout)
  log.info('monitor session opened', { id: r.m.agent.id, ok: went.ok, ...(went.ok ? {} : { err: went.message }) })
  if (went.ok) return c.io.quit()
  c.s.note = { text: went.message, tone: 'bad' }
}

const STOP_TONE = { ok: 'ok', gone: 'warn', failed: 'bad' } as const

export function stopOne(c: Ctx, key: string, remember: boolean): void {
  const { s, io } = c
  const r = rowOf(c, key)
  if (!r) return
  if (remember) {
    try {
      io.dontAskStop()
      s.options.askStop = false
    } catch (err) {
      log.warn('setting not saved', { key: 'hub.askStopMonitor', err: errorMessage(err) })
    }
  }
  const words = { name: r.m.description, title: r.m.agent.title }
  const result = io.stop(r.m)
  if (result.unreadable !== undefined) log.warn('processes unreadable', { err: errorMessage(result.unreadable) })
  const told = describeStop(result, r.m, words)
  log[told.level](told.message, told.fields)
  s.note = { text: told.text, tone: STOP_TONE[told.tone] }
}
