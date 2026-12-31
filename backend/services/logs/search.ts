import { runInNewContext } from 'node:vm'
import { LEVELS, type Level, type LogLine, LogLineKind, type Query, hasRegex, matches, normalize } from '../../core/logline.ts'
import { containers, dockerLogs, found, inPlace, originOf } from './docker.ts'
import { type LogsAsk, allowed, chooseFollowed, kubeLogsAll, kubeLogsPod, onePod, pods, readError, shortPod, splitPrefix, workload } from './kube.ts'
import { type Place, SourceId, nameOf, placeText } from '../../core/log-place.ts'
import { readStamp, splitStamp } from './stamp.ts'
import { Lines } from './stream.ts'
import type { Origin } from './types.ts'
import { LogProblem, type LogWorld, finished, lastLine } from './world.ts'

const MOST_BYTES = 20 << 20
const REGEX_MS = 400
const MOST_GROUPS = 12
const HOUR = 3600_000

export type SearchAsk = { query: Query; levels: readonly Level[] | null; from: number | null; to: number | null; previous: boolean; limit: number }
export type LineGroup = { text: string; level: Level; count: number; firstAt: number; lastAt: number; ref: string }
export type Found = {
  place: string
  total: number
  groups: LineGroup[]
  lines: LogLine[]
  reach: number | null
  searched: { n: number; of: number }
  isCut: boolean
  isOut: boolean
  why: string | null
}

export class SlowRegex extends LogProblem {
  constructor() {
    super('That regex takes too long: make it simpler')
  }
}

export function filterLines(lines: readonly LogLine[], query: Query, levels: readonly Level[] | null): LogLine[] {
  const keep = levels ? new Set(levels) : null
  const isKept = (l: LogLine) => (!keep || keep.has(l.level)) && matches(l, query)
  const run = () => lines.filter(isKept)
  if (!hasRegex(query)) return run()
  try {
    return runInNewContext('run()', { run }, { timeout: REGEX_MS }) as LogLine[]
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code === 'ERR_SCRIPT_EXECUTION_TIMEOUT') throw new SlowRegex()
    throw err
  }
}

export function groupLines(lines: readonly LogLine[]): LineGroup[] {
  const by = new Map<string, LineGroup>()
  for (const l of lines) {
    if (l.head || l.kind === LogLineKind.Event) continue
    const key = `${l.level} ${normalize(l.text)}`
    const g = by.get(key)
    if (g) {
      g.count++
      g.lastAt = Math.max(g.lastAt, l.at)
      g.firstAt = Math.min(g.firstAt, l.at)
    } else by.set(key, { text: l.text.slice(0, 300), level: l.level, count: 1, firstAt: l.at, lastAt: l.at, ref: l.ref })
  }
  return [...by.values()].sort((a, b) => LEVELS.indexOf(a.level) - LEVELS.indexOf(b.level) || b.count - a.count).slice(0, MOST_GROUPS)
}

const MOST_SPLIT = 10
type Job = { n: number; stopsPast: boolean; cmd: string[]; read: (line: string) => { from: Origin; stamp: string; text: string } | null }
type Plan = { jobs: Job[]; n: number; of: number; heads: string[][] }

const since = (from: number | null): { since?: string } => (from ? { since: new Date(from).toISOString() } : {})

async function plan(place: Place, w: LogWorld, ask: Pick<SearchAsk, 'from' | 'to' | 'previous'>): Promise<Plan> {
  if (place.source === SourceId.Docker) {
    const all = await containers(w)
    const here = found(inPlace(all, place), place)
    if (ask.previous) throw new LogProblem('Docker keeps one log for a container, the runs before its last restart included')
    return {
      jobs: here.map(c => ({
        n: 1,
        stopsPast: true,
        cmd: dockerLogs(c.id, since(ask.from)),
        read: line => {
          const s = splitStamp(line)
          return s ? { from: originOf(c, all), ...s } : null
        },
      })),
      n: here.length,
      of: here.length,
      heads: here.slice(0, 3).map(c => dockerLogs(c.id, {})),
    }
  }
  const [context = '', namespace = '', seg = '', podName, container] = place.path
  await allowed(w, context)
  const name = nameOf(seg)
  const f = podName ? null : await workload(w, context, namespace, seg)
  const units = f ? await pods(w, context, namespace, f) : [await onePod(w, context, namespace, podName ?? '', seg)]
  const chosen = chooseFollowed(units)
  if (!chosen.length) throw new LogProblem(units.length ? 'None of its pods has started yet' : 'It has no pods right now')
  const read: Job['read'] = line => {
    const p = splitPrefix(line)
    const s = p ? splitStamp(p.rest) : null
    return p && s ? { from: { key: `${p.pod}/${p.container}`, place: placeText([context, namespace, seg, p.pod, p.container]), pod: p.pod, short: shortPod(p.pod, name), container: p.container }, ...s } : null
  }
  const count = (list: typeof units) => list.reduce((n, u) => n + u.containers, 0)
  const o: LogsAsk = { ...since(ask.from), previous: ask.previous }
  const isSplit = ask.to !== null && chosen.length <= MOST_SPLIT
  const isWhole = !podName && f && !isSplit && count(units) === count(chosen)
  const jobs = isWhole ? [{ n: count(chosen), stopsPast: false, cmd: kubeLogsAll(w, context, namespace, f.selector, o) }] : chosen.map(u => ({ n: container ? 1 : u.containers, stopsPast: container !== undefined, cmd: kubeLogsPod(w, context, namespace, u.pod, container ?? null, o) }))
  const oldest = [...chosen].sort((a, b) => b.ageS - a.ageS).slice(0, 2)
  return { jobs: jobs.map(j => ({ ...j, read })), n: count(chosen), of: count(units), heads: oldest.map(u => kubeLogsPod(w, context, namespace, u.pod, container ?? null, {})) }
}

const SLACK_MS = 2000
type Budget = { bytes: number; until: number; isOut: boolean; procs: Set<{ kill: () => void }> }
type Outcome = { errors: string[]; isDone: boolean }

async function readJob(job: Job, w: LogWorld, budget: Budget, to: number | null, onLine: (from: Origin, stamp: string, text: string) => void): Promise<Outcome> {
  const errors: string[] = []
  let said = ''
  const past = new Set<string>()
  let isPast = false
  const stop = () => {
    budget.isOut = true
    for (const p of budget.procs) p.kill()
  }
  const proc = w.start(
    job.cmd,
    line => {
      if (budget.isOut || isPast) return
      const r = job.read(line)
      if (r && to !== null && (readStamp(r.stamp)?.ms ?? 0) > to + SLACK_MS) {
        past.add(r.from.key)
        if (!job.stopsPast || past.size < job.n) return
        isPast = true
        proc.proc.kill('SIGTERM')
        return
      }
      budget.bytes -= line.length + 1
      if (budget.bytes < 0) return stop()
      if (r) return onLine(r.from, r.stamp, r.text)
      if (!line.trim()) return
      said = line
      const error = readError(line)
      if (error) errors.push(error)
    },
    'newline',
  )
  const mine = { kill: () => void proc.proc.kill('SIGTERM') }
  budget.procs.add(mine)
  if (budget.isOut) mine.kill()
  const timer = setTimeout(stop, Math.max(1, budget.until - performance.now()))
  const code = await finished(proc)
  clearTimeout(timer)
  budget.procs.delete(mine)
  if (!budget.isOut && !isPast && code && !errors.length) errors.push(lastLine(said).replace(/^error(?: from \w+)?(?: \(\w+\))?: /i, '') || `${job.cmd[0]} stopped early, exit ${code}`)
  return { errors, isDone: !budget.isOut }
}

const AT_ONCE = 5
type Read = { lines: LogLine[]; n: number; of: number; isCut: boolean; isOut: boolean; why: string | null }

async function readAll(place: Place, w: LogWorld, ask: Pick<SearchAsk, 'from' | 'to' | 'previous'>, until = performance.now() + w.timing.search): Promise<Read> {
  const p = await plan(place, w, ask)
  const reader = new Lines()
  const raws: { order: bigint; line: LogLine }[] = []
  const budget: Budget = { bytes: MOST_BYTES, until, isOut: false, procs: new Set() }
  const errors: string[] = []
  let n = 0
  const queue = [...p.jobs]
  const work = async () => {
    for (let job = queue.shift(); job && !budget.isOut; job = queue.shift()) {
      const got = await readJob(job, w, budget, ask.to, (from, stamp, text) => {
        const raw = reader.read(from, stamp, text)
        if (raw) raws.push(raw)
      })
      errors.push(...got.errors)
      if (got.isDone) n += Math.max(0, job.n - got.errors.length)
    }
  }
  await Promise.all(Array.from({ length: Math.min(AT_ONCE, queue.length) }, work))
  const first = errors[0]
  if (!raws.length && !n && first && !budget.isOut) throw new LogProblem(ask.previous && /previous terminated container/.test(first) ? 'There is no earlier run to read: kubectl keeps only the one before the last restart' : first)
  raws.sort((a, b) => (a.order < b.order ? -1 : a.order > b.order ? 1 : 0))
  const lines = raws.map(r => r.line)
  const last = lines.at(-1)
  const limit = budget.bytes < 0 ? 'at 20 MB' : `after ${Math.round(w.timing.search / 1000)} seconds`
  const why = [
    budget.isOut ? `It stopped ${limit}${last ? `, so lines after ${new Date(last.at).toISOString()} were not all read` : ''}` : '',
    first ? `Couldn’t read ${errors.length === 1 ? 'one container' : `${errors.length} containers`}: ${first}` : '',
  ].filter(Boolean)
  return { lines, n, of: p.of, isCut: budget.isOut || errors.length > 0, isOut: budget.isOut, why: why.length ? why.join('. ') : null }
}

const NEWEST = [3 * 60_000, HOUR / 4, HOUR, 6 * HOUR, 24 * HOUR]
async function readNewest(place: Place, w: LogWorld, ask: SearchAsk): Promise<Read> {
  const whole = await readAll(place, w, ask)
  if (ask.from !== null || ask.previous || !whole.isOut) return whole
  const until = performance.now() + w.timing.search
  let best: Read | null = null
  for (const back of NEWEST) {
    const from = (ask.to ?? w.now()) - back
    const r = await readAll(place, w, { from, to: ask.to, previous: false }, until)
    if (r.isOut) break
    if (r.lines.length) best = { ...r, isCut: true, why: [`There is more than it can read at once, so it read only from ${new Date(from).toISOString()}. Give from and to for older lines`, r.why ?? ''].filter(Boolean).join('. ') }
  }
  return best ?? whole
}

const within = (l: LogLine, from: number | null, to: number | null): boolean => (from === null || l.at >= from) && (to === null || l.at <= to)

export async function search(place: Place, w: LogWorld, ask: SearchAsk): Promise<Found> {
  const got = await readNewest(place, w, ask)
  const inRange = got.lines.filter(l => within(l, ask.from, ask.to))
  const hits = filterLines(inRange, ask.query, ask.levels)
  return {
    place: placeText(place.path),
    total: hits.length,
    groups: groupLines(hits),
    lines: hits.slice(-ask.limit),
    reach: got.lines[0]?.at ?? null,
    searched: { n: got.n, of: got.of },
    isCut: got.isCut,
    isOut: got.isOut,
    why: got.why,
  }
}

const BACK = [HOUR / 4, HOUR, 6 * HOUR, 24 * HOUR, 30 * 24 * HOUR]
const NARROWED = 6

export async function earlier(place: Place, w: LogWorld, before: number, limit: number, query: Query, levels: readonly Level[] | null): Promise<Found> {
  const look = (back: number | null) => search(place, w, { query, levels, from: back === null ? 0 : before - back, to: before - 1, previous: false, limit })
  let known: { back: number; found: Found } | null = null
  for (const back of [...BACK, null]) {
    const found = await look(back)
    if (!found.isOut) {
      if (found.total >= limit || back === null) return found
      known = { back, found }
      continue
    }
    if (known?.found.total) return { ...known.found, isCut: true }
    let low = known?.back ?? 0
    let high = back ?? 365 * 24 * HOUR
    for (let i = 0; i < NARROWED; i++) {
      const middle = (low + high) / 2
      const narrow = await look(middle)
      if (narrow.isOut) high = middle
      else if (narrow.total) return { ...narrow, isCut: true }
      else low = middle
    }
    throw new LogProblem('There are too many lines here to load at once: pick a time range instead')
  }
  throw new LogProblem('Nothing earlier')
}

export async function reach(place: Place, w: LogWorld): Promise<number | null> {
  const p = await plan(place, w, { from: null, to: null, previous: false })
  const firsts = await Promise.all(
    p.heads.map(
      cmd =>
        new Promise<number | null>(resolve => {
          let at: number | null = null
          const proc = w.start(
            cmd,
            line => {
              if (at !== null) return
              const s = splitStamp(splitPrefix(line)?.rest ?? line)
              at = s ? (readStamp(s.stamp)?.ms ?? null) : null
              if (at !== null) proc.proc.kill('SIGTERM')
            },
            'newline',
          )
          const timer = setTimeout(() => proc.proc.kill('SIGTERM'), w.timing.search)
          void proc.exited.then(() => {
            clearTimeout(timer)
            resolve(at)
          })
        }),
    ),
  )
  const known = firsts.filter((x): x is number => x !== null)
  return known.length ? Math.min(...known) : null
}
