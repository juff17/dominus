import { errorMessage } from '../../core/log.ts'
import { isAhead, steadyClock } from '../../core/steady.ts'
import type { Streaming } from './watch/logs-stream.ts'
import { type Container, type Inspected, containers, dockerLogs, dockerStatus, found, inPlace, inspect, originOf } from './docker.ts'
import type { Place } from '../../core/log-place.ts'
import { readStamp, splitStamp } from './stamp.ts'
import type { Sink, Status } from './types.ts'
import { type LogWorld, finished, pause } from './world.ts'

const MOST = 50
const POLL_PART = 0.5
const BACK_MS = 1000
type Reading = { proc: Streaming; error: string; lines: number; at: number; isDropped: boolean }

function changeOf(short: string, was: Inspected | undefined, now: Inspected): { text: string; isBad: boolean } | null {
  const isNewRun = was !== undefined && was.startedAt !== now.startedAt
  const how = `exit ${now.exit}${now.oom ? ', out of memory' : ''}`
  if (now.status === 'running') {
    if (!isNewRun) return null
    const isByItself = now.restarts > was.restarts
    return { text: isByItself ? `${short} stopped and was restarted by Docker, ${now.restarts} time${now.restarts === 1 ? '' : 's'} so far` : `${short} was restarted`, isBad: isByItself }
  }
  if (was?.status === 'running') return { text: `${short} stopped, ${how}`, isBad: true }
  return isNewRun ? { text: `${short} started and stopped again, ${how}`, isBad: true } : null
}

export async function followDocker(place: Place, sink: Sink, w: LogWorld, signal: AbortSignal, tailOf: (n: number) => number, onRestart: (keys?: readonly string[]) => void): Promise<void> {
  const live = new Map<string, Reading>()
  const heard = new Map<string, string>()
  let states = new Map<string, Inspected>()
  let restarted: Status['restarted'] = null
  let isFirst = true
  let wait = w.timing.retry

  const openedRun = new Map<string, string>()
  const seenFirst = new Set<string>()
  let lookedAt = 0
  let rest = w.timing.retry
  let openAt = 0
  const passed = steadyClock(w.now)
  let refused: string | null = null

  const drop = (id: string) => {
    const entry = live.get(id)
    if (!entry) return
    entry.isDropped = true
    entry.proc.proc.kill('SIGTERM')
    live.delete(id)
  }
  const stop = () => {
    for (const id of [...live.keys()]) drop(id)
  }
  signal.addEventListener('abort', stop)

  const open = (c: Container, all: readonly Container[], n: number, state: Inspected) => {
    const from = originOf(c, all)
    const last = heard.get(c.id)
    if (last) onRestart([c.id])
    const now = w.now()
    const startedAt = Date.parse(state.startedAt) || lookedAt
    const missed = new Date(Math.min(lookedAt, startedAt) - BACK_MS).toISOString()
    const isNewRun = openedRun.get(c.id) !== state.startedAt
    const again = Math.min(isAhead(lookedAt, now) ? now - w.timing.retryMost : lookedAt, isNewRun && !isAhead(startedAt, now) ? startedAt : now) - BACK_MS
    const range = last ? { since: isAhead(readStamp(last)?.ms ?? 0, now) ? new Date(again).toISOString() : last } : isFirst || seenFirst.has(c.id) ? { tail: tailOf(n) } : { since: missed }
    const read = { error: '', lines: 0, at: passed(), isDropped: false }
    const proc = w.start(
      dockerLogs(c.id, { follow: true, ...range }),
      line => {
        if (read.isDropped) return
        const s = splitStamp(line)
        if (!s) {
          if (line.trim()) read.error = line.trim()
          return
        }
        read.lines++
        heard.set(c.id, s.stamp)
        if (refused !== null) {
          refused = null
          sink.problem(null)
        }
        sink.line(from, s.stamp, s.text)
      },
      'newline',
    )
    const entry: Reading = Object.assign(read, { proc })
    live.set(c.id, entry)
    openedRun.set(c.id, state.startedAt)
    void finished(entry.proc, signal).then(code => {
      if (live.get(c.id) !== entry) return
      live.delete(c.id)
      rest = passed() - entry.at >= w.timing.poll && (entry.lines > 0 || !code) ? w.timing.retry : Math.min(rest * 2, w.timing.retryMost)
      openAt = passed() + rest
      if (!code) return
      w.log.warn('log stream ended', { path: from.place, exit: code, err: entry.error, lines: entry.lines })
      if (entry.lines || /no such container/i.test(entry.error)) return
      refused = `Docker: ${entry.error.replace(/^Error response from daemon: /, '') || `docker logs failed, exit ${code}`}`
      sink.problem(refused)
    })
  }

  while (!signal.aborted) {
    try {
      const askedAt = w.now()
      const all = await containers(w)
      const here = found(inPlace(all, place), place)
      const now = await inspect(w, here.map(c => c.id))
      if (signal.aborted) return
      for (const c of here) {
        const state = now.get(c.id)
        if (!state) continue
        const change = isFirst ? null : changeOf(originOf(c, all).short, states.get(c.id), state)
        if (!change) continue
        const { key: _, ...from } = originOf(c, all)
        sink.event(from, change.text, w.now(), change.isBad)
        if (state.status === 'running') restarted = { pod: c.name, short: from.short, at: Date.parse(state.startedAt) || w.now() }
      }
      states = now
      for (const id of [...live.keys()]) {
        if (!here.some(c => c.id === id)) drop(id)
      }
      if (isFirst) for (const c of here) seenFirst.add(c.id)
      for (const id of [...openedRun.keys()]) {
        if (here.some(c => c.id === id)) continue
        openedRun.delete(id)
        heard.delete(id)
        seenFirst.delete(id)
      }
      const follow = here.slice(0, MOST)
      for (const c of follow) {
        const state = now.get(c.id)
        if (!state || live.has(c.id)) continue
        const isNewRun = openedRun.get(c.id) !== state.startedAt && Date.parse(state.startedAt) > 0
        if (isFirst || isNewRun || (state.status === 'running' && passed() >= openAt)) open(c, all, follow.length, state)
      }
      const status = dockerStatus(place, here, all, w.now(), restarted)
      sink.status(here.length > MOST ? { ...status, following: { n: MOST, of: here.length } } : status)
      if (!live.size ? !here.some(c => c.state === 'running') : [...live.values()].every(l => !l.error && passed() - l.at > w.timing.steady)) refused = null
      sink.problem(refused)
      lookedAt = askedAt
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
