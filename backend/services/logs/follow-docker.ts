import { errorMessage } from '../../core/log.ts'
import type { Streaming } from '../watchers/logs.ts'
import { type Container, type Inspected, containers, dockerLogs, dockerStatus, found, inPlace, inspect, originOf } from './docker.ts'
import type { Place } from './place.ts'
import { splitStamp } from './stamp.ts'
import type { Sink, Status } from './types.ts'
import { type LogWorld, pause } from './world.ts'

const MOST = 50
const POLL_PART = 0.5


const endedText = (short: string, was: Inspected | undefined, now: Inspected): string | null => {
  const how = `exit ${now.exit}${now.oom ? ', out of memory' : ''}`
  if (now.status === 'running') return was && was.startedAt !== now.startedAt ? `${short} restarted${was.status === 'running' ? `, ${how}` : ''}` : null
  return was?.status === 'running' ? `${short} stopped, ${how}` : null
}

export async function followDocker(place: Place, sink: Sink, w: LogWorld, signal: AbortSignal, tailOf: (n: number) => number, onRestart: () => void): Promise<void> {
  const live = new Map<string, Streaming>()
  const last = new Map<string, string>()
  let states = new Map<string, Inspected>()
  let restarted: Status['restarted'] = null
  let isFirst = true
  let wait = w.timing.retry

  const stop = () => {
    for (const l of live.values()) l.proc.kill('SIGTERM')
    live.clear()
  }
  signal.addEventListener('abort', stop)

  const open = (c: Container, all: readonly Container[], n: number) => {
    const from = originOf(c, all)
    const since = last.get(c.id)
    if (since) onRestart()
    const proc = w.start(dockerLogs(c.id, { follow: true, ...(since ? { since } : { tail: tailOf(n) }) }), line => {
      const s = splitStamp(line)
      if (!s) return
      last.set(c.id, s.stamp)
      sink.line(from, s.stamp, s.text)
    })
    live.set(c.id, proc)
    void proc.exited.then(() => {
      if (live.get(c.id) === proc) live.delete(c.id)
    })
  }

  while (!signal.aborted) {
    try {
      const all = await containers(w)
      const here = found(inPlace(all, place), place)
      const now = await inspect(w, here.map(c => c.id))
      if (signal.aborted) return
      for (const c of here) {
        const state = now.get(c.id)
        if (!state) continue
        const text = isFirst ? null : endedText(originOf(c, all).short, states.get(c.id), state)
        if (!text) continue
        const { key: _, ...from } = originOf(c, all)
        sink.event(from, text, w.now(), state.status !== 'running' || state.exit !== 0)
        if (state.status === 'running') restarted = { pod: c.name, short: from.short, at: Date.parse(state.startedAt) || w.now() }
      }
      states = now
      for (const id of [...live.keys()]) {
        if (here.some(c => c.id === id)) continue
        live.get(id)?.proc.kill('SIGTERM')
        live.delete(id)
      }
      const follow = here.slice(0, MOST)
      for (const c of follow) {
        if (!live.has(c.id) && (c.state === 'running' || isFirst)) open(c, all, follow.length)
      }
      const status = dockerStatus(place, here, all, w.now(), restarted)
      sink.status(here.length > MOST ? { ...status, following: { n: MOST, of: here.length } } : status)
      sink.problem(null)
      isFirst = false
      wait = w.timing.retry
      await pause(w.timing.poll * POLL_PART, signal)
    } catch (err) {
      if (signal.aborted) return
      sink.problem(errorMessage(err))
      await pause(wait, signal)
      wait = Math.min(wait * 2, w.timing.retryMost)
    }
  }
}
