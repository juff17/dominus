import { errorMessage } from '../../core/log.ts'
import { steadyClock } from '../../core/steady.ts'
import type { Streaming } from './watch/logs-stream.ts'
import { type Found, type LogsAsk, allowed, chooseFollowed, isChosen, kubeLogsAll, kubeLogsPod, kubeStatus, lastEnd, onePod, pods, readError, shortPod, splitPrefix, workload } from './kube.ts'
import { type Place, nameOf, placeText } from '../../core/log-place.ts'
import { readStamp, splitStamp } from './stamp.ts'
import { type Origin, type Sink, type Status, Tone, type Unit } from './types.ts'
import { LogProblem, type LogWorld, finished, pause } from './world.ts'

const ALL = '*'
const SMALL = 50
const BACK_MS = 10_000
const MOST_ASKED = 3
const SLACK_MS = 50
const FURTHEST_BACK_MS = 10 * 60_000

const printOf = (u: Unit): string => `${u.restarts}/${u.isStarted ? 1 : 0}/${u.isRunning ? 1 : 0}`
type Reading = { proc: Streaming; error: string; lines: number; at: number; from: number; isDropped: boolean }
const containersOf = (units: readonly Unit[]): number => units.reduce((n, u) => n + u.containers, 0)

export async function followKube(place: Place, sink: Sink, w: LogWorld, signal: AbortSignal, tailOf: (n: number) => number, onRestart: (keys?: readonly string[]) => void, code: () => string | null): Promise<void> {
  const [context = '', namespace = '', seg = '', podName, container] = place.path
  const name = nameOf(seg)
  const live = new Map<string, Reading>()
  let units: Unit[] = []
  let prints = new Map<string, string>()
  const replaced = new Set<string>()
  let followed = new Set<string>()
  let found = null as Found | null
  let listedAt = 0
  let listedBefore = 0
  let newest = 0
  let progress = { ready: 0, at: 0 }
  let restarted: Status['restarted'] = null
  let wait = w.timing.retry
  let rest = w.timing.retry
  let openAt = 0
  const passed = steadyClock(w.now)
  let refused: string | null = null
  let unsure: number | null = null
  let isUnsureTold = false
  let wake: (() => void) | null = null
  let woke = false
  let looked = ''
  let changedAt = passed()

  const drop = (key: string) => {
    const entry = live.get(key)
    if (!entry) return
    entry.isDropped = true
    entry.proc.proc.kill('SIGTERM')
    live.delete(key)
  }
  const stop = () => {
    for (const key of [...live.keys()]) drop(key)
  }
  signal.addEventListener('abort', stop)

  const originOf = (pod: string, c: string): Origin => ({ key: `${pod}/${c}`, place: placeText([context, namespace, seg, pod, c]), pod, short: shortPod(pod, name), container: c })

  const isRead = (): void => {
    if (refused === null) return
    refused = null
    sink.problem(null)
  }

  const open = (key: string, ask: (o: LogsAsk) => string[], n: number) => {
    if (signal.aborted) return
    const floor = Math.min(newest, listedBefore || newest)
    const start = unsure === null ? floor : Math.max(Math.min(unsure, floor), floor - FURTHEST_BACK_MS)
    if (unsure !== null && unsure < start - 1000) {
      if (!isUnsureTold) sink.event({ place: placeText(place.path), pod: '', short: '', container: '' }, `Lines from ${new Date(unsure).toISOString().slice(11, 19)} to ${new Date(start).toISOString().slice(11, 19)} UTC of a pod that couldn’t be read are left out`, w.now(), true)
      isUnsureTold = true
      unsure = start
    }
    const from = newest ? start : w.now()
    const back: LogsAsk = newest ? { since: new Date(from - BACK_MS).toISOString() } : { tail: tailOf(n) }
    const read = { error: '', lines: 0, at: passed(), from, isDropped: false }
    const proc = w.start(
      ask({ follow: true, ...back }),
      raw => {
        if (read.isDropped) return
        const p = splitPrefix(raw)
        const s = p ? splitStamp(p.rest) : null
        if (!p || !s) {
          const error = p ? null : readError(raw)
          if (error) {
            read.error = error
            unsure = Math.min(unsure ?? read.from, read.from)
          }
          return
        }
        read.lines++
        isRead()
        const at = readStamp(s.stamp)?.ms ?? 0
        if (at > newest) newest = at
        sink.line(originOf(p.pod, p.container), s.stamp, s.text)
      },
      'newline',
    )
    const entry: Reading = Object.assign(read, { proc })
    live.set(key, entry)
    void finished(entry.proc, signal).then(() => {
      if (live.get(key) !== entry) return
      live.delete(key)
      const lasted = passed() - entry.at
      rest = lasted >= w.timing.poll && (entry.lines > 0 || !entry.error) ? w.timing.retry : Math.min(rest * 2, w.timing.retryMost)
      openAt = passed() + rest
      if (entry.error) w.log.warn('log stream ended', { path: placeText(place.path), err: entry.error, ms: lasted, lines: entry.lines })
      if (entry.error && !entry.lines) {
        refused = entry.error
        sink.problem(refused)
      }
      woke = true
      wake?.()
    })
  }

  const list = async (): Promise<Unit[]> => (podName ? [await onePod(w, context, namespace, podName, seg)] : pods(w, context, namespace, found as Found))

  const tell = async (next: readonly Unit[]) => {
    const was = new Map(units.map(u => [u.pod, u]))
    for (const u of next) {
      const old = was.get(u.pod)
      if (!old || u.ageS >= old.ageS) continue
      replaced.add(u.pod)
      sink.event({ place: placeText([...place.path.slice(0, 3), u.pod]), pod: u.pod, short: u.short, container: '' }, `${u.short} was replaced by a new pod of the same name`, w.now(), false)
    }
    const again = next.filter(u => !replaced.has(u.pod) && (was.get(u.pod)?.restarts ?? u.restarts) < u.restarts)
    for (const [i, u] of again.entries()) {
      const end = i < MOST_ASKED ? await lastEnd(w, context, namespace, u.pod).catch((err: unknown) => {
        w.log.debug('why a pod restarted not read', { path: placeText(place.path), err: errorMessage(err) })
        return null
      }) : null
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

  const reconcile = () => {
    const choice = podName ? units.filter(u => u.isStarted) : chooseFollowed(units, followed)
    const next = new Set(choice.map(u => u.pod))
    const changed = choice.filter(u => prints.get(u.pod) !== printOf(u) || replaced.has(u.pod)).map(u => u.pod)
    const isRested = passed() >= openAt - SLACK_MS
    const left = [...followed].filter(p => !next.has(p))
    const isWhole = !podName && containersOf(units) <= SMALL
    if (isWhole) {
      for (const key of [...live.keys()]) if (key !== ALL) drop(key)
      const whole = live.get(ALL)
      const isBroken = whole !== undefined && whole.error !== '' && passed() - whole.at >= rest
      if (isBroken) rest = Math.min(rest * 2, w.timing.retryMost)
      const hasMore = choice.some(u => u.isRunning)
      if (changed.length || left.length || isBroken || (!whole && hasMore && isRested)) {
        drop(ALL)
        if (newest) onRestart()
        if (choice.length) open(ALL, o => kubeLogsAll(w, context, namespace, (found as Found).selector, o), containersOf(choice))
      }
    } else {
      drop(ALL)
      for (const p of left) drop(p)
      for (const p of changed) if (live.has(p)) drop(p)
      const missing = choice.filter(u => !live.has(u.pod) && ((u.isRunning && isRested) || changed.includes(u.pod)))
      if (missing.length && newest) onRestart(missing.map(u => u.pod))
      for (const u of missing) open(u.pod, o => kubeLogsPod(w, context, namespace, u.pod, container ?? null, o), containersOf(choice))
    }
    replaced.clear()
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

  const nextLook = (): number => {
    const now = [found?.print, found?.version, ...units.map(u => `${u.pod} ${printOf(u)} ${u.say}`)].join('\n')
    const isWell = !found?.rollout && refused === null && unsure === null && units.every(u => u.tone === Tone.Ok || u.tone === Tone.Off) && [...live.values()].every(l => !l.error)
    if (woke || now !== looked || !isWell) changedAt = passed()
    looked = now
    return passed() - changedAt >= w.timing.quietAfter ? Math.max(w.timing.poll, w.timing.quietPoll) : w.timing.poll
  }

  while (!signal.aborted) {
    try {
      if (!listedAt) await allowed(w, context)
      if (!isChosen(w, context)) {
        stop()
        throw new LogProblem(`${context} isn’t one of the kubectl contexts Dominus may read`)
      }
      const was: string | undefined = found?.print
      found = podName ? null : await workload(w, context, namespace, seg)
      if (signal.aborted) return
      const isDue = Math.abs(w.now() - listedAt) >= (units.length > SMALL ? w.timing.list : w.timing.poll * 0.9)
      if (podName || !listedAt || isDue || found?.print !== was || !live.size) {
        const next = await list()
        if (signal.aborted) return
        if (listedAt) await tell(next)
        if (signal.aborted) return
        units = next
        listedBefore = listedAt
        listedAt = w.now()
        reconcile()
      } else if (woke) reconcile()
      const look = nextLook()
      woke = false
      report()
      const isSteady = live.size > 0 && [...live.values()].every(l => !l.error && passed() - l.at > w.timing.steady)
      if (isSteady) {
        unsure = null
        isUnsureTold = false
      }
      if (isSteady || !units.some(u => u.isRunning)) refused = null
      sink.problem(refused)
      wait = w.timing.retry
      const woken = new Promise<void>(resolve => {
        wake = resolve
        if (woke) resolve()
      })
      const nap = new AbortController()
      const both = AbortSignal.any([signal, nap.signal])
      await Promise.race([pause(look, both), woken.then(() => pause(rest, both))])
      nap.abort()
      wake = null
    } catch (err) {
      if (signal.aborted) return
      looked = ''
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
