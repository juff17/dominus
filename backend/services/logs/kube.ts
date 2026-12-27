import { text } from '../../core/coerce.ts'
import { own } from '../../core/own.ts'
import { onPath } from '../../core/forge.ts'
import { isRecord, num, rec, records, str } from '../../core/json.ts'
import { warnOnce } from '../../core/log.ts'
import { Kind, type Place, kindSegment, nameOf, placeText, splitKind } from './place.ts'
import { type ClusterEvent, type Rollout, RolloutState, type Status, Tone, type Unit } from './types.ts'
import { LogProblem, type LogWorld, lastLine } from './world.ts'

type World = Pick<LogWorld, 'run' | 'kubeconfig' | 'contexts' | 'now' | 'log'>

const REQUEST_S = 10
const RUN_MS = 20_000
const CONTEXTS_MS = 30_000
export const MOST_FOLLOWED = 50

const config = (w: Pick<LogWorld, 'kubeconfig'>): string[] => (w.kubeconfig() ? [`--kubeconfig=${w.kubeconfig()}`] : [])

const kubectl = (w: Pick<LogWorld, 'kubeconfig'>, context: string, namespace: string | null, ...rest: string[]): string[] => ['kubectl', ...config(w), `--context=${context}`, ...(namespace ? [`--namespace=${namespace}`] : []), ...rest]

function failure(err: string, code: string | undefined, context: string): LogProblem {
  const said = lastLine(err).replace(/^error: /i, '')
  if (code === 'ETIMEDOUT' || /timeout|deadline exceeded|i\/o timeout/i.test(said)) return new LogProblem(`${context} isn’t answering`)
  if (/unauthorized|must be logged in|provide credentials|getting credentials|token.*expired/i.test(said)) return new LogProblem(`Log in to ${context} again: ${said}`)
  return new LogProblem(said || `kubectl failed on ${context}`)
}

async function get(w: World, context: string, namespace: string | null, args: string[], partial = false): Promise<string> {
  const r = await w.run(kubectl(w, context, namespace, 'get', ...args, `--request-timeout=${REQUEST_S}s`), { timeout: RUN_MS, maxBuffer: 64 << 20 })
  if (!r.ok && !(partial && r.out.trim())) throw failure(r.err, r.code, context)
  return r.out
}

let listed: { key: string; at: number; names: string[] } | null = null
export async function contexts(w: World): Promise<string[]> {
  if (!onPath('kubectl')) throw new LogProblem('kubectl isn’t installed')
  const key = w.kubeconfig()
  if (!listed || listed.key !== key || w.now() - listed.at > CONTEXTS_MS) {
    const r = await w.run(['kubectl', ...config(w), 'config', 'get-contexts', '-o', 'name'], { timeout: RUN_MS })
    if (!r.ok) throw new LogProblem(lastLine(r.err) || 'kubectl can’t read its config')
    listed = { key, at: w.now(), names: r.out.split('\n').map(s => s.trim()).filter(Boolean) }
  }
  const only = w.contexts()
  return only.length ? listed.names.filter(n => only.includes(n)) : listed.names
}
export const forgetContexts = (): void => {
  listed = null
}

export const isChosen = (w: Pick<LogWorld, 'contexts'>, context: string): boolean => !w.contexts().length || w.contexts().includes(context)

export async function allowed(w: World, context: string): Promise<void> {
  if (!(await contexts(w)).includes(context)) throw new LogProblem(`${context} isn’t one of the kubectl contexts Dominus may read`)
}

const NONE = /^<(none|nil)>$/
const cells = (line: string): string[] => line.trim().split(/\s{2,}/).map(c => (NONE.test(c) ? '' : c))

export async function namespaces(w: World, context: string): Promise<string[]> {
  const out = await get(w, context, null, ['namespaces', '--no-headers', '-o', 'custom-columns=NAME:.metadata.name'])
  return out.split('\n').map(s => s.trim()).filter(Boolean)
}

export type Workload = { kind: Kind; name: string; meta: string; tone: Tone }
const KIND_OF: Record<string, Kind> = { Deployment: Kind.Deployment, StatefulSet: Kind.Statefulset, DaemonSet: Kind.Daemonset, CronJob: Kind.Cronjob, Job: Kind.Job }
const COLUMNS = ['KIND:.kind', 'NAME:.metadata.name', 'WANT:.spec.replicas', 'READY:.status.readyReplicas', 'DESIRED:.status.desiredNumberScheduled', 'HAVE:.status.numberReady', 'LAST:.status.lastScheduleTime', 'OWNER:.metadata.ownerReferences[0].kind', 'DONE:.status.succeeded', 'ACTIVE:.status.active', 'FAILED:.status.failed'].join(',')

export async function workloads(w: World, context: string, namespace: string): Promise<Workload[]> {
  const out = await get(w, context, namespace, ['deployments,statefulsets,daemonsets,cronjobs,jobs', '--no-headers', '-o', `custom-columns=${COLUMNS}`], true)
  return out
    .split('\n')
    .filter(l => l.trim())
    .flatMap((l): Workload[] => {
      const [k = '', name = '', want = '', ready = '', desired = '', have = '', last = '', owner = '', done = '', active = '', failed = ''] = cells(l)
      const kind = own(KIND_OF, k)
      if (!kind || !name || (kind === Kind.Job && owner === 'CronJob')) return []
      if (kind === Kind.Cronjob) return [{ kind, name, meta: last ? `ran ${last.slice(11, 16)}` : 'not run yet', tone: Tone.Off }]
      if (kind === Kind.Job) return [{ kind, name, ...(done ? { meta: 'finished', tone: Tone.Off } : failed && !active ? { meta: 'failed', tone: Tone.Bad } : { meta: 'running', tone: Tone.Ok }) }]
      const n = Number(kind === Kind.Daemonset ? desired : want) || 0
      const up = Number(kind === Kind.Daemonset ? have : ready) || 0
      return [{ kind, name, meta: `${up}/${n}`, tone: n === 0 ? Tone.Off : up >= n ? Tone.Ok : up ? Tone.Warn : Tone.Bad }]
    })
    .sort((a, b) => a.name.localeCompare(b.name))
}

export type Found = { kind: Kind; name: string; selector: string; want: number; ready: number; version: string; rollout: Omit<Rollout, 'state' | 'progressAt'> | null; progressAt: number; print: string; isPastDeadline: boolean }

const NAME_OF: Record<string, Kind> = KIND_OF
const MOST_STREAMS = 1000
const imageTag = (image: string): string => {
  const at = image.indexOf('@')
  const plain = at < 0 ? image : image.slice(0, at)
  const colon = plain.lastIndexOf(':')
  return colon > plain.lastIndexOf('/') ? plain.slice(colon + 1) : at < 0 ? 'latest' : image.slice(at + 1, at + 20)
}

export function selectorOf(spec: unknown): string {
  const s = rec(rec(spec).selector)
  const labels = Object.entries(rec(s.matchLabels)).map(([k, v]) => `${k}=${text(v)}`)
  const more = records(s.matchExpressions).flatMap(e => {
    const key = str(e.key)
    const values = Array.isArray(e.values) ? e.values.map(text).join(',') : ''
    if (e.operator === 'In') return [`${key} in (${values})`]
    if (e.operator === 'NotIn') return [`${key} notin (${values})`]
    if (e.operator === 'Exists') return [key]
    return e.operator === 'DoesNotExist' ? [`!${key}`] : []
  })
  return [...labels, ...more].join(',')
}

const timeOf = (v: unknown): number => Date.parse(str(v)) || 0

export function readWorkload(v: unknown): Found | null {
  const o = rec(v)
  const kind = own(NAME_OF, str(o.kind))
  if (!kind) return null
  const spec = rec(o.spec)
  const status = rec(o.status)
  const meta = rec(o.metadata)
  const image = str(records(rec(rec(rec(kind === Kind.Cronjob ? rec(spec.jobTemplate).spec : spec).template).spec).containers)[0]?.image)
  const isDaemon = kind === Kind.Daemonset
  const want = isDaemon ? num(status.desiredNumberScheduled) : kind === Kind.Cronjob || kind === Kind.Job ? 0 : (typeof spec.replicas === 'number' ? spec.replicas : 1)
  const ready = isDaemon ? num(status.numberReady) : num(status.readyReplicas)
  const updated = isDaemon ? num(status.updatedNumberScheduled) : num(status.updatedReplicas)
  const total = isDaemon ? want : num(status.replicas)
  const available = isDaemon ? num(status.numberAvailable) : num(status.availableReplicas ?? status.readyReplicas)
  const isSeen = num(status.observedGeneration) >= num(meta.generation)
  const isRolling = (kind === Kind.Deployment || kind === Kind.Statefulset || isDaemon) && want > 0 && (!isSeen || updated < want || total > updated)
  const isSettling = kind === Kind.Deployment && want > 0 && available < updated && updated >= want && total === updated
  const progress = records(status.conditions).find(c => c.type === 'Progressing')
  const isDoneBefore = progress?.reason === 'NewReplicaSetAvailable'
  return {
    kind,
    name: str(meta.name),
    selector: selectorOf(spec),
    want,
    ready,
    version: image ? imageTag(image) : '',
    rollout: isRolling || (isSettling && !isDoneBefore) ? { version: image ? imageTag(image) : '', updated, ready, want, startedAt: null } : null,
    progressAt: timeOf(progress?.lastUpdateTime),
    print: [num(meta.generation), num(status.replicas), updated, ready, available, num(status.unavailableReplicas)].join('.'),
    isPastDeadline: progress?.reason === 'ProgressDeadlineExceeded',
  }
}

export async function workload(w: World, context: string, namespace: string, seg: string): Promise<Found> {
  const named = splitKind(seg)
  const name = named?.name ?? seg
  const first = named?.kind ?? Kind.Deployment
  const look = async (kinds: string): Promise<Found | null> => {
    const out = await get(w, context, namespace, [kinds, name, '--ignore-not-found', '-o', 'json'], true)
    if (!out.trim()) return null
    const v: unknown = JSON.parse(out)
    return readWorkload(isRecord(v) && v.kind === 'List' ? records(v.items)[0] : v)
  }
  const found = (await look(first)) ?? (named ? null : await look('statefulset,daemonset,cronjob,job'))
  if (!found) throw new LogProblem(`${context} has no ${named?.kind ?? 'workload'} ${name} in ${namespace}`)
  return found.kind === Kind.Cronjob ? { ...found, selector: await lastJobs(w, context, namespace, found.name) } : found
}

const JOBS_KEPT = 3
async function lastJobs(w: World, context: string, namespace: string, cronjob: string): Promise<string> {
  const out = await get(w, context, namespace, ['jobs', '--no-headers', '--sort-by=.metadata.creationTimestamp', '-o', 'custom-columns=NAME:.metadata.name,OWNER:.metadata.ownerReferences[0].name'])
  const mine = out.split('\n').filter(l => l.trim()).map(cells).filter(([, owner]) => owner === cronjob).map(([name]) => name)
  return `job-name in (${(mine.length ? mine.slice(-JOBS_KEPT) : ['none']).join(',')})`
}

const AGE = /(\d+)([smhdy])/g
const SECONDS: Record<string, number> = { s: 1, m: 60, h: 3600, d: 86_400, y: 31_536_000 }
export const ageS = (age: string): number => [...age.matchAll(AGE)].reduce((n, m) => n + Number(m[1]) * (SECONDS[m[2] ?? ''] ?? 0), 0)

export function parseTable(out: string): Record<string, string>[] {
  const [head = '', ...rows] = out.split('\n').filter(l => l.trim())
  const names = [...head.matchAll(/\S+(?: \S+)*/g)].map(m => ({ name: m[0], at: m.index }))
  return rows.map(row => Object.fromEntries(names.map(({ name, at }, i) => [name, row.slice(at, names[i + 1]?.at).trim()])))
}

const GROUPS: readonly [RegExp, string, string, Tone][] = [
  [/OOMKilled/, 'oom', 'Out of memory', Tone.Bad],
  [/CrashLoopBackOff|Error|RunContainerError|CreateContainer/, 'crash', 'Crashing', Tone.Bad],
  [/ImagePull|ErrImage|InvalidImageName/, 'image', 'Can’t pull the image', Tone.Bad],
  [/Evicted|NodeLost|Unknown|Failed/, 'lost', 'Lost', Tone.Bad],
  [/Pending|SchedulingGated/, 'pending', 'Waiting for a node', Tone.Warn],
  [/ContainerCreating|PodInitializing|^Init:/, 'starting', 'Starting', Tone.Warn],
  [/Terminating/, 'stopping', 'Stopping', Tone.Off],
  [/Completed|Succeeded/, 'finished', 'Finished', Tone.Off],
]

export function shortPod(pod: string, workload: string): string {
  const rest = pod.startsWith(`${workload}-`) ? pod.slice(workload.length + 1) : pod
  return rest.split('-').at(-1) || rest || pod
}

export function readPods(out: string, name: string): Unit[] {
  return parseTable(out).map(r => {
    const pod = r.NAME ?? ''
    const [up = 0, of = 1] = (r.READY ?? '').split('/').map(n => Number.parseInt(n, 10) || 0)
    const status = r.STATUS ?? ''
    const isRunning = status === 'Running'
    const [, group, groupName, tone] = GROUPS.find(([re]) => re.test(status)) ?? [null, ...(isRunning && up >= of ? (['ready', 'Ready', 'ok'] as const) : (['notready', 'Not ready', 'warn'] as const))]
    const restarts = Number.parseInt(r.RESTARTS ?? '0', 10) || 0
    return {
      pod,
      short: shortPod(pod, name),
      containers: of || 1,
      ready: isRunning && up >= of,
      isStarted: up > 0 || (!/^(pending|starting|image)$/.test(group) && !/^CreateContainer/.test(status)),
      isRunning,
      group,
      groupName,
      tone,
      say: [isRunning ? '' : status, restarts ? `${restarts} restart${restarts === 1 ? '' : 's'}` : ''].filter(Boolean).join(', '),
      restarts,
      ageS: ageS(r.AGE ?? ''),
      hash: r['POD-TEMPLATE-HASH'] || r['CONTROLLER-REVISION-HASH'] || '',
    }
  })
}

export async function pods(w: World, context: string, namespace: string, f: Pick<Found, 'name' | 'selector'>): Promise<Unit[]> {
  const out = await get(w, context, namespace, ['pods', `--selector=${f.selector}`, '--label-columns=pod-template-hash,controller-revision-hash'])
  return readPods(out, f.name)
}

export async function onePod(w: World, context: string, namespace: string, pod: string, seg: string): Promise<Unit> {
  const out = await get(w, context, namespace, ['pods', pod, '--ignore-not-found'])
  const [unit] = readPods(out, nameOf(seg))
  if (unit) return unit
  const siblings = await pods(w, context, namespace, await workload(w, context, namespace, seg)).catch((err: unknown) => {
    warnOnce(w.log, 'pods beside a missing one not listed', err, { path: `${context}/${namespace}/${pod}` })
    return []
  })
  const named = siblings.filter(u => u.short === pod)
  if (named.length === 1 && named[0]) return named[0]
  throw new LogProblem(`${context} has no pod ${pod} in ${namespace}`)
}

const CONTAINERS = '{range .spec.initContainers[*]}{.name}{"\\tinit\\n"}{end}{range .spec.containers[*]}{.name}{"\\t\\n"}{end}'
export async function podContainers(w: World, context: string, namespace: string, pod: string): Promise<{ name: string; isInit: boolean }[]> {
  const out = await get(w, context, namespace, ['pod', pod, '-o', `jsonpath=${CONTAINERS}`])
  return out.split('\n').filter(l => l.trim()).map(l => ({ name: l.split('\t')[0] ?? '', isInit: l.includes('\tinit') }))
}

export type Ended = { container: string; restarts: number; reason: string; exit: number; at: number }
const ENDED = '{range .status.containerStatuses[*]}{.name}|{.restartCount}|{.lastState.terminated.reason}|{.lastState.terminated.exitCode}|{.lastState.terminated.finishedAt}{"\\n"}{end}'
export async function lastEnd(w: World, context: string, namespace: string, pod: string): Promise<Ended | null> {
  const out = await get(w, context, namespace, ['pod', pod, '--ignore-not-found', '-o', `jsonpath=${ENDED}`])
  const all = out.split('\n').filter(Boolean).map((l): Ended => {
    const [container = '', restarts = '', reason = '', exit = '', at = ''] = l.split('|')
    return { container, restarts: Number.parseInt(restarts, 10) || 0, reason, exit: Number.parseInt(exit, 10) || 0, at: Date.parse(at) || 0 }
  })
  return all.filter(e => e.at).sort((a, b) => b.at - a.at)[0] ?? null
}

const oneLine = (text: string): string => text.replace(/\s+/g, ' ').trim()
export async function clusterEvents(w: World, context: string, namespace: string, about: readonly string[]): Promise<ClusterEvent[]> {
  const lists = await Promise.all(
    about.map(async name => {
      const out = await get(w, context, namespace, ['events', `--field-selector=involvedObject.name=${name}`, '-o', 'json'])
      return records(rec(out.trim() ? JSON.parse(out) : null).items).map((e): ClusterEvent => {
        const series = rec(e.series)
        const n = num(series.count) || num(e.count)
        const at = timeOf(series.lastObservedTime) || timeOf(e.lastTimestamp) || timeOf(e.eventTime) || timeOf(rec(e.metadata).creationTimestamp)
        return { at, about: name, text: `${str(e.reason)}: ${oneLine(str(e.message))}${n > 1 ? ` (${n} times)` : ''}`.slice(0, 400), tone: e.type === 'Warning' ? Tone.Warn : Tone.Ok }
      })
    }),
  )
  return lists.flat().sort((a, b) => b.at - a.at)
}

const WORST: Record<Tone, number> = { bad: 0, warn: 1, ok: 2, off: 3 }
export function chooseFollowed(units: readonly Unit[], had: ReadonlySet<string> = new Set(), most = MOST_FOLLOWED): Unit[] {
  const live = units.filter(u => u.isStarted)
  if (live.reduce((n, u) => n + u.containers, 0) <= most) return live
  const isTrouble = (u: Unit) => u.tone === Tone.Bad || u.tone === Tone.Warn
  const ranked = [...live].sort((a, b) => Number(isTrouble(b)) - Number(isTrouble(a)) || WORST[a.tone] - WORST[b.tone] || Number(had.has(b.pod)) - Number(had.has(a.pod)) || a.ageS - b.ageS)
  const out: Unit[] = []
  let n = 0
  for (const u of ranked) {
    if (n + u.containers > most) continue
    out.push(u)
    n += u.containers
  }
  return out
}

const COMMON = ['--timestamps', '--prefix', '--ignore-errors=true']
export type LogsAsk = { follow?: boolean; since?: string; tail?: number; previous?: boolean }
const range = (o: LogsAsk): string[] => [...(o.follow ? ['--follow'] : []), ...(o.previous ? ['--previous'] : []), ...(o.since ? [`--since-time=${o.since}`] : []), `--tail=${o.tail ?? -1}`]
export const kubeLogsAll = (w: Pick<LogWorld, 'kubeconfig'>, context: string, namespace: string, selector: string, o: LogsAsk): string[] =>
  kubectl(w, context, namespace, 'logs', `--selector=${selector}`, '--all-containers=true', `--max-log-requests=${MOST_STREAMS}`, ...COMMON, ...range(o))
export const kubeLogsPod = (w: Pick<LogWorld, 'kubeconfig'>, context: string, namespace: string, pod: string, container: string | null, o: LogsAsk): string[] =>
  kubectl(w, context, namespace, 'logs', pod, ...(container ? [`--container=${container}`] : ['--all-containers=true']), `--max-log-requests=${MOST_STREAMS}`, ...COMMON, ...range(o))

const UNREADY = /is waiting to start|PodInitializing|has not been created|pods "[^"]*" not found/i
export const readError = (line: string): string | null => (/^error\b/i.test(line.trim()) && !UNREADY.test(line) ? line.trim().replace(/^error(?: from server)?(?: \(\w+\))?: /i, '') : null)

export function splitPrefix(line: string): { pod: string; container: string; rest: string } | null {
  const m = /^\[pod\/([^/\]]+)\/([^\]]+)\] ?/.exec(line)
  return m ? { pod: m[1] ?? '', container: m[2] ?? '', rest: line.slice(m[0].length) } : null
}

const since = (ms: number): string => {
  const s = Math.max(0, Math.round(ms / 1000))
  return s < 60 ? `${s}s` : s < 3600 ? `${Math.floor(s / 60)}m` : `${Math.floor(s / 3600)}h`
}
export const ageText = (s: number): string => (s >= 86_400 ? `${Math.floor(s / 86_400)}d` : since(s * 1000))

export function kubeStatus(place: Place, f: Found | null, units: readonly Unit[] | null, o: { now: number; progressAt: number; stalledMs: number; following: Status['following']; restarted: Status['restarted']; code: string | null }): Status {
  const troubled = (units ?? []).filter(u => u.tone === Tone.Bad || u.tone === Tone.Warn)
  const base = { place: placeText(place.path), following: o.following, restarted: o.restarted, code: o.code, checkedAt: o.now, notReady: troubled.slice(0, 10).map(u => ({ pod: u.pod, short: u.short, say: u.say || u.groupName })) }
  if (!f) {
    const u = units?.[0]
    const ready = (units ?? []).filter(x => x.ready).length
    return { ...base, kind: 'pod', say: u ? (u.ready ? `ready${u.say ? `, ${u.say}` : ''}` : u.say || u.groupName) : 'gone', tone: u?.tone ?? Tone.Off, total: units?.length ?? 0, ready, version: '', rollout: null }
  }
  if (f.kind === Kind.Cronjob || f.kind === Kind.Job) {
    const running = (units ?? []).filter(u => u.ready).length
    return { ...base, kind: f.kind, say: running ? 'running now' : (troubled[0]?.groupName ?? 'not running now'), tone: troubled.length ? (troubled[0]?.tone ?? Tone.Off) : running ? Tone.Ok : Tone.Off, total: units?.length ?? 0, ready: running, version: f.version, rollout: null }
  }
  const missing = Math.max(0, f.want - f.ready)
  const rollout: Rollout | null = f.rollout ? { ...f.rollout, progressAt: o.progressAt, state: f.isPastDeadline || o.now - o.progressAt > o.stalledMs ? RolloutState.Stalled : RolloutState.Running } : null
  const say = rollout
    ? rollout.state === RolloutState.Stalled
      ? `Rollout stalled ${since(o.now - o.progressAt)}`
      : rollout.updated < rollout.want
        ? `Rolling out, ${rollout.updated} of ${rollout.want}`
        : 'Rolling out, finishing'
    : f.want === 0
      ? 'scaled to 0'
      : missing
        ? `${missing.toLocaleString('en-US')} of ${f.want.toLocaleString('en-US')} not ready`
        : `${f.ready.toLocaleString('en-US')} ready`
  const tone: Tone = rollout ? (rollout.state === RolloutState.Stalled ? Tone.Warn : Tone.Ok) : f.want === 0 ? Tone.Off : missing === f.want ? Tone.Bad : missing ? Tone.Warn : Tone.Ok
  return { ...base, kind: f.kind, say, tone, total: f.want, ready: f.ready, version: f.version, rollout }
}

export const workloadSegment = (x: Pick<Workload, 'kind' | 'name'>): string => kindSegment(x.kind, x.name)
