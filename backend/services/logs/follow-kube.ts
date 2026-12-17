import { errorMessage } from '../../core/log.ts'
import type { Streaming } from '../watchers/logs.ts'
import { type Found, type LogsAsk, allowed, chooseFollowed, kubeLogsAll, kubeLogsPod, kubeStatus, lastEnd, onePod, pods, shortPod, splitPrefix, workload } from './kube.ts'
import { type Place, nameOf, placeText } from './place.ts'
import { readStamp, splitStamp } from './stamp.ts'
import type { Origin, Sink, Status, Unit } from './types.ts'
import { type LogWorld, lastLine, pause } from './world.ts'

const ALL = '*'
const SMALL = 50
const BACK_MS = 10_000
const MOST_ASKED = 3

const printOf = (u: Unit): string => `${u.restarts}/${u.isStarted ? 1 : 0}`
const containersOf = (units: readonly Unit[]): number => units.reduce((n, u) => n + u.containers, 0)

export async function followKube(place: Place, sink: Sink, w: LogWorld, signal: AbortSignal, tailOf: (n: number) => number, onRestart: () => void, code: () => string | null): Promise<void> {
  const [context = '', namespace = '', seg = '', podName, container] = place.path
  const name = nameOf(seg)
  const live = new Map<string, { proc: Streaming; said: string; lines: number }>()
  let units: Unit[] = []
  let prints = new Map<string, string>()
  let followed = new Set<string>()
  let found = null as Found | null
  let listedAt = 0
  let newest = 0
  let progress = { ready: 0, at: 0 }
  let restarted: Status['restarted'] = null
  let wait = w.timing.retry
  let wake: (() => void) | null = null

  const stop = () => {
    for (const l of live.values()) l.proc.proc.kill('SIGTERM')
    live.clear()
  }
  signal.addEventListener('abort', stop)

  const originOf = (pod: string, c: string): Origin => ({ key: `${pod}/${c}`, place: placeText([context, namespace, seg, pod, c]), pod, short: shortPod(pod, name), container: c })

  const open = (key: string, ask: (o: LogsAsk) => string[], n: number, gapMs: number) => {
    const back: LogsAsk = newest ? { since: new Date(newest - BACK_MS - gapMs).toISOString() } : { tail: tailOf(n) }
    const entry = { proc: undefined as unknown as Streaming, said: '', lines: 0 }
    entry.proc = w.start(ask({ follow: true, ...back }), raw => {
      const p = splitPrefix(raw)
      const s = p ? splitStamp(p.rest) : null
      if (!p || !s) {
        if (raw.trim()) entry.said = raw
        return
      }
      entry.lines++
      const at = readStamp(s.stamp)?.ms ?? 0
      if (at > newest) newest = at
      sink.line(originOf(p.pod, p.container), s.stamp, s.text)
    })
    live.set(key, entry)
    void entry.proc.exited.then(() => {
      if (live.get(key) !== entry) return
      live.delete(key)
      if (!entry.lines && entry.said) w.log.debug('log stream said', { path: placeText(place.path), err: lastLine(entry.said) })
      wake?.()
    })
  }

  const drop = (key: string) => {
    live.get(key)?.proc.proc.kill('SIGTERM')
    live.delete(key)
  }

  const list = async (): Promise<Unit[]> => (podName ? [await onePod(w, context, namespace, podName, name)] : pods(w, context, namespace, found as Found))

  const tell = async (next: readonly Unit[]) => {
    const was = new Map(units.map(u => [u.pod, u]))
    const again = next.filter(u => (was.get(u.pod)?.restarts ?? u.restarts) < u.restarts)
    for (const [i, u] of again.entries()) {
      const end = i < MOST_ASKED ? await lastEnd(w, context, namespace, u.pod).catch(() => null) : null
      const why = end ? `: ${end.reason || 'ended'}, exit ${end.exit}` : ''
      const at = end?.at || w.now()
      sink.event({ place: placeText([...place.path.slice(0, 3), u.pod]), pod: u.pod, short: u.short, container: end?.container ?? '' }, `${u.short} restarted${u.restarts > 1 ? ` for the ${ordinal(u.restarts)} time` : ''}${why}`, at, true)
      restarted = { pod: u.pod, short: u.short, at }
    }
    const isRollout = next.length <= SMALL
    if (!isRollout) return
    const now = new Map(next.map(u => [u.pod, u]))
    for (const u of next) if (!was.has(u.pod)) sink.event({ place: placeText([...place.path.slice(0, 3), u.pod]), pod: u.pod, short: u.short, container: '' }, `${u.short} was added`, w.now(), false)
    for (const u of units) if (!now.has(u.pod)) sink.event({ place: placeText([...place.path.slice(0, 3), u.pod]), pod: u.pod, short: u.short, container: '' }, `${u.short} is gone`, w.now(), false)
  }

  const reconcile = (gapMs: number) => {
    const choice = podName ? units.filter(u => u.isStarted) : chooseFollowed(units, followed)
    const next = new Set(choice.map(u => u.pod))
    const changed = choice.filter(u => prints.get(u.pod) !== printOf(u)).map(u => u.pod)
    const left = [...followed].filter(p => !next.has(p))
    const isWhole = !podName && containersOf(units) <= SMALL
    if (isWhole) {
      for (const key of [...live.keys()]) if (key !== ALL) drop(key)
      const hasMore = choice.some(u => u.group !== 'finished')
      if (changed.length || left.length || (!live.has(ALL) && hasMore)) {
        if (live.has(ALL) || newest) onRestart()
        drop(ALL)
        if (choice.length) open(ALL, o => kubeLogsAll(w, context, namespace, (found as Found).selector, o), containersOf(choice), gapMs)
      }
    } else {
      drop(ALL)
      for (const p of left) drop(p)
      for (const p of changed) if (live.has(p)) drop(p)
      const missing = choice.filter(u => !live.has(u.pod) && (u.group !== 'finished' || changed.includes(u.pod)))
      if (missing.length && newest) onRestart()
      for (const u of missing) open(u.pod, o => kubeLogsPod(w, context, namespace, u.pod, container ?? null, o), containersOf(choice), gapMs)
    }
    prints = new Map(units.map(u => [u.pod, printOf(u)]))
    followed = next
  }

  const report = () => {
    const now = w.now()
    const f = found
    if (f?.rollout) {
      const fresh = f.rollout.updated * 1e6 + f.ready
      if (!progress.at || fresh !== progress.ready) progress = { ready: fresh, at: progress.at ? now : f.progressAt || now }
    } else progress = { ready: 0, at: 0 }
    const of = containersOf(units)
    const n = containersOf(units.filter(u => followed.has(u.pod)))
    const status = kubeStatus(place, f, units, { now, progressAt: progress.at, stalledMs: w.timing.stalled, following: !podName && of > SMALL ? { n, of } : null, restarted, code: code() })
    const hashes = [...units].sort((a, b) => a.ageS - b.ageS)
    const newestHash = hashes[0]?.hash
    const oldestNew = newestHash ? Math.max(...units.filter(u => u.hash === newestHash).map(u => u.ageS)) : 0
    sink.status(status.rollout && newestHash ? { ...status, rollout: { ...status.rollout, startedAt: now - oldestNew * 1000 } } : status)
  }

  while (!signal.aborted) {
    try {
      if (!listedAt) await allowed(w, context)
      const was: string | undefined = found?.print
      found = podName ? null : await workload(w, context, namespace, seg)
      if (signal.aborted) return
      const isDue = w.now() - listedAt >= (units.length > SMALL ? w.timing.list : w.timing.poll * 0.9)
      if (podName || !listedAt || isDue || found?.print !== was || !live.size) {
        const next = await list()
        if (signal.aborted) return
        if (listedAt) await tell(next)
        const gap = listedAt ? w.now() - listedAt : 0
        units = next
        listedAt = w.now()
        reconcile(gap)
      }
      report()
      sink.problem(null)
      wait = w.timing.retry
      const woken = new Promise<void>(resolve => {
        wake = resolve
      })
      const nap = new AbortController()
      const both = AbortSignal.any([signal, nap.signal])
      await Promise.race([pause(w.timing.poll, both), woken.then(() => pause(w.timing.retry, both))])
      nap.abort()
      wake = null
    } catch (err) {
      if (signal.aborted) return
      sink.problem(errorMessage(err))
      await pause(wait, signal)
      wait = Math.min(wait * 2, w.timing.retryMost)
    }
  }
}

function ordinal(n: number): string {
  const end = n % 100 > 10 && n % 100 < 14 ? 'th' : (['th', 'st', 'nd', 'rd'][n % 10] ?? 'th')
  return `${n}${end}`
}
