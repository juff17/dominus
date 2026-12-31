import { onPath } from '../../../core/forge.ts'
import { type Clock, type Out, CLOCK, type Filter, LOG, RECONNECT_FIRST, RECONNECT_MOST, REPLAY_KEEP, TIMING, parseSince, stamp } from './logs-filter.ts'
import { type K8sArgs, type Pod, type Pods, kubectl, podKey, podOf, podStates, renewedContainers, reportPodChanges, resolveSelector } from './logs-pods.ts'
import { type Run, type Streaming, run, startStream } from './logs-stream.ts'
import { show } from '../../../agents/watching/reply.ts'
import { type Sleep, Exit, sleepS } from '../../../agents/watching/shared.ts'

export class Replays {
  readonly keep: number
  recent = new Map<string, [number, string][]>()
  owed = new Map<string, Map<string, number>>()
  last: [number, number] | null = null
  readonly clock: Clock

  constructor(keep = REPLAY_KEEP, clock: Clock = CLOCK) {
    this.keep = keep
    this.clock = clock
  }

  replayed(key: string, line: string): boolean {
    this.last = [this.clock.now(), this.clock.mono()]
    const owed = this.owed.get(key)
    if (owed?.size) {
      const n = owed.get(line) ?? 0
      if (n) {
        owed.set(line, n - 1)
        return true
      }
      this.owed.delete(key)
    }
    const t = this.clock.mono()
    const q = this.recent.get(key) ?? []
    this.recent.set(key, q)
    q.push([t, line])
    while (q.length && t - q[0][0] > this.keep) q.shift()
    return false
  }

  private kept(k: string, pods: ReadonlySet<string>, renewed: ReadonlySet<string>): boolean {
    return pods.has(podOf(k)) && !renewed.has(k) && !renewed.has(podKey(podOf(k), null))
  }

  forget(pods: ReadonlySet<string>, renewed: ReadonlySet<string>): void {
    this.recent = new Map([...this.recent].filter(([k]) => this.kept(k, pods, renewed)))
    this.owed = new Map([...this.owed].filter(([k]) => this.kept(k, pods, renewed)))
  }

  restart(since: number, pods: ReadonlySet<string> | null = null, renewed: ReadonlySet<string> = new Set()): void {
    if (pods !== null) this.recent = new Map([...this.recent].filter(([k]) => pods.has(podOf(k))))
    this.recent = new Map([...this.recent].filter(([k]) => !renewed.has(k) && !renewed.has(podKey(podOf(k), null))))
    this.owed = new Map(
      [...this.recent].map(([k, q]) => {
        const counts = new Map<string, number>()
        for (const [t, line] of q) if (t >= since) counts.set(line, (counts.get(line) ?? 0) + 1)
        return [k, counts]
      }),
    )
  }
}

export function feedPrefixed(line: string, filt: Pick<Filter, 'feed'>, replays?: Replays | null): void {
  const m = /^\[pod\/([^/\]]+)\/([^\]]+)\] ?([^\n]*)/.exec(line)
  if (m) {
    if (replays?.replayed(podKey(m[1], m[2]), m[3])) return
    filt.feed(m[1], m[3])
  } else filt.feed('kubectl', line)
}

export type K8sDeps = { sleep: Sleep; clock: Clock; run: Run; start: (cmd: readonly string[], onLine: (line: string) => void) => Streaming }
const k8sDeps = (): K8sDeps => ({ sleep: sleepS, clock: CLOCK, run, start: startStream })

const sameKeys = (a: Pods, b: Pods): boolean => a.size === b.size && [...a.keys()].every(k => b.has(k))

export async function runK8s(args: K8sArgs & { since?: string | null }, filt: Filter, out: Out, deps: K8sDeps = k8sDeps()): Promise<never> {
  if (!onPath('kubectl')) {
    out('[setup] cannot watch: kubectl is not installed. Install it, then start the watcher again.')
    LOG.error('kubectl missing', { cmd: ['kubectl'] })
    throw new Exit(1)
  }
  const { sleep, clock } = deps
  const selector = await resolveSelector(args, out, deps.run, sleep)
  let since = parseSince(args.since, clock.now)
  let pods = await podStates(args, selector, deps.run)
  let wait = RECONNECT_FIRST
  while (pods === null) {
    if (wait === RECONNECT_FIRST) out(`[watch] cannot reach ${args.context}: its pods can't be listed, retrying`)
    await sleep(wait)
    wait = Math.min(wait * 2, RECONNECT_MOST)
    pods = await podStates(args, selector, deps.run)
  }
  if (!pods.size) out(`[status] no pods match ${selector} in ${args.context}/${args.namespace}`)
  for (const name of [...pods.keys()].sort()) {
    const p = pods.get(name) as Pod
    if (p.reasons.size) out(`[status] ${name}: ${[...p.reasons].map(show).sort().join(', ')}`)
  }

  let failures = 0
  const replays = new Replays(REPLAY_KEEP, clock)
  for (;;) {
    let restart: [number, Set<string>, Set<string>] | null = null
    let forget: [Set<string>, Set<string>] | null = null
    const where = `${pods.size} pod(s) ${selector} in ${args.context}/${args.namespace}`
    if (!failures) out(`[watch] attached to ${where} (since ${stamp(since)})`)
    const streams = Math.max(50, [...pods.values()].reduce((n, p) => n + (p.containers ?? 1), 0) + 5)
    const cmd = kubectl(args, 'logs', '-f', '-l', selector, '--all-containers', '--prefix', '--max-log-requests', String(streams), '--since-time', stamp(since), '--tail=-1')
    const started = clock.mono()
    const streamFrom = Math.floor(clock.now() / 1000) * 1000 + 1000
    const proc = deps.start(cmd, line => feedPrefixed(line, filt, replays))
    let broke = false
    while (!proc.done()) {
      const left = TIMING.streamOk - (clock.mono() - started)
      const timeout = failures && left > 0 ? Math.min(TIMING.podPoll, left + 0.05) : TIMING.podPoll
      let timer: NodeJS.Timeout | undefined
      await Promise.race([proc.exited, new Promise<void>(resolve => (timer = setTimeout(resolve, timeout * 1000)))])
      clearTimeout(timer)
      if (proc.done()) continue
      filt.flushRepeats()
      if (failures && clock.mono() - started >= TIMING.streamOk) {
        failures = 0
        filt.notice(`[watch] log stream back for ${where}`)
      }
      const now = await podStates(args, selector, deps.run)
      if (now === null) continue
      reportPodChanges(pods, now, out)
      const renewed = renewedContainers(pods, now, streamFrom)
      if (!sameKeys(now, pods) || renewed.size) {
        pods = now
        since = clock.now() - TIMING.podPoll * 1000
        restart = [clock.mono() - TIMING.podPoll - 1, new Set(pods.keys()), renewed]
        failures = 0
        proc.proc.kill('SIGTERM')
        broke = true
        break
      }
      pods = now
    }
    if (!broke) {
      failures = clock.mono() - started >= TIMING.streamOk ? 0 : failures + 1
      const backoff = Math.min(RECONNECT_FIRST * 2 ** Math.max(failures - 1, 0), RECONNECT_MOST)
      if (failures <= 1) filt.notice(`[watch] log stream ended (exit ${proc.code() ?? 'unknown'}), reconnecting`)
      LOG[failures <= 1 ? 'warn' : 'debug']('log stream ended', { exit: proc.code(), failures, waitMs: backoff * 1000 })
      const now = await podStates(args, selector, deps.run)
      let renewed = new Set<string>()
      if (now !== null) {
        reportPodChanges(pods, now, out)
        renewed = renewedContainers(pods, now)
        pods = now
      }
      const last = replays.last
      if (last && last[1] >= started) {
        since = last[0] - 1000
        restart = [last[1] - 2, new Set(pods.keys()), renewed]
      } else if (renewed.size) forget = [new Set(pods.keys()), renewed]
      await sleep(backoff)
    }
    await Promise.race([proc.ended, sleepS(5)])
    if (restart) replays.restart(...restart)
    else if (forget) replays.forget(...forget)
  }
}
