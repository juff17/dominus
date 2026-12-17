import { runInNewContext } from 'node:vm'
import { type Level, type LogLine, type Query, LEVELS, hasRegex, matches, normalize } from '../../core/logline.ts'
import { containers, dockerLogs, found, inPlace, originOf } from './docker.ts'
import { type LogsAsk, allowed, chooseFollowed, kubeLogsAll, kubeLogsPod, onePod, pods, shortPod, splitPrefix, workload } from './kube.ts'
import { type Place, nameOf, placeText } from './place.ts'
import { readStamp, splitStamp } from './stamp.ts'
import { Lines } from './stream.ts'
import type { Origin } from './types.ts'
import { LogProblem, type LogWorld, lastLine } from './world.ts'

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

export function withFolded(all: readonly LogLine[], hits: readonly LogLine[]): LogLine[] {
  const heads = new Set(hits.map(l => l.head ?? l.ref))
  return all.filter(l => heads.has(l.head ?? l.ref))
}

export function groupLines(lines: readonly LogLine[]): LineGroup[] {
  const by = new Map<string, LineGroup>()
  for (const l of lines) {
    if (l.head || l.kind === 'event') continue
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

type Job = { cmd: string[]; read: (line: string) => { from: Origin; stamp: string; text: string } | null }
type Plan = { jobs: Job[]; n: number; of: number; heads: string[][] }

const since = (from: number | null): { since?: string } => (from ? { since: new Date(from).toISOString() } : {})

async function plan(place: Place, w: LogWorld, ask: Pick<SearchAsk, 'from' | 'previous'>): Promise<Plan> {
  if (place.source === 'docker') {
    const all = await containers(w)
    const here = found(inPlace(all, place), place)
    if (ask.previous) throw new LogProblem('Docker keeps one log for a container, the runs before its last restart included')
    return {
      jobs: here.map(c => ({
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
  const units = f ? await pods(w, context, namespace, f) : [await onePod(w, context, namespace, podName ?? '', name)]
  const chosen = chooseFollowed(units)
  if (!chosen.length) throw new LogProblem(units.length ? 'None of its pods has started yet' : 'It has no pods right now')
  const read: Job['read'] = line => {
    const p = splitPrefix(line)
    const s = p ? splitStamp(p.rest) : null
    return p && s ? { from: { key: `${p.pod}/${p.container}`, place: placeText([context, namespace, seg, p.pod, p.container]), pod: p.pod, short: shortPod(p.pod, name), container: p.container }, ...s } : null
  }
  const count = (list: typeof units) => list.reduce((n, u) => n + u.containers, 0)
  const o: LogsAsk = { ...since(ask.from), previous: ask.previous }
  const isWhole = !podName && f && count(units) === count(chosen)
  const jobs = isWhole ? [kubeLogsAll(w, context, namespace, f.selector, o)] : chosen.map(u => kubeLogsPod(w, context, namespace, u.pod, container ?? null, o))
  const oldest = [...chosen].sort((a, b) => b.ageS - a.ageS).slice(0, 2)
  return { jobs: jobs.map(cmd => ({ cmd, read })), n: count(chosen), of: count(units), heads: oldest.map(u => kubeLogsPod(w, context, namespace, u.pod, container ?? null, {})) }
}

type Budget = { bytes: number; until: number; isOut: boolean }

async function readJob(job: Job, w: LogWorld, budget: Budget, onLine: (from: Origin, stamp: string, text: string) => void): Promise<string> {
  let said = ''
  let n = 0
  const proc = w.start(job.cmd, line => {
    if (budget.isOut) return
    budget.bytes -= line.length + 1
    if (budget.bytes < 0) {
      budget.isOut = true
      proc.proc.kill('SIGTERM')
      return
    }
    const r = job.read(line)
    if (r) {
      n++
      onLine(r.from, r.stamp, r.text)
    } else if (line.trim()) said = line
  })
  const left = Math.max(1, budget.until - performance.now())
  const timer = setTimeout(() => {
    budget.isOut = true
    proc.proc.kill('SIGTERM')
  }, left)
  await proc.exited
  await proc.ended
  clearTimeout(timer)
  return n ? '' : said
}

const AT_ONCE = 5

async function readAll(place: Place, w: LogWorld, ask: Pick<SearchAsk, 'from' | 'previous'>): Promise<{ lines: LogLine[]; plan: Plan; isCut: boolean; why: string | null }> {
  const p = await plan(place, w, ask)
  const reader = new Lines()
  const raws: { order: bigint; line: LogLine }[] = []
  const budget: Budget = { bytes: MOST_BYTES, until: performance.now() + w.timing.search, isOut: false }
  let said = ''
  const queue = [...p.jobs]
  const work = async () => {
    for (let job = queue.shift(); job && !budget.isOut; job = queue.shift()) {
      said =
        (await readJob(job, w, budget, (from, stamp, text) => {
          const raw = reader.read(from, stamp, text)
          if (raw) raws.push(raw)
        })) || said
    }
  }
  await Promise.all(Array.from({ length: Math.min(AT_ONCE, queue.length) }, work))
  if (!raws.length && said && !budget.isOut) throw new LogProblem(ask.previous && /previous terminated container/.test(said) ? 'No container here has restarted, so there is no earlier run' : lastLine(said).replace(/^error: /i, ''))
  raws.sort((a, b) => (a.order < b.order ? -1 : a.order > b.order ? 1 : 0))
  const why = budget.isOut ? (budget.bytes < 0 ? 'It stopped at 20 MB' : `It stopped after ${Math.round(w.timing.search / 1000)} seconds`) : null
  return { lines: raws.map(r => r.line), plan: p, isCut: budget.isOut, why }
}

const within = (l: LogLine, from: number | null, to: number | null): boolean => (from === null || l.at >= from) && (to === null || l.at <= to)

export async function search(place: Place, w: LogWorld, ask: SearchAsk): Promise<Found> {
  const got = await readAll(place, w, ask)
  const inRange = got.lines.filter(l => within(l, ask.from, ask.to))
  const hits = filterLines(inRange, ask.query, ask.levels)
  return {
    place: placeText(place.path),
    total: hits.length,
    groups: groupLines(hits),
    lines: hits.slice(-ask.limit),
    reach: got.lines[0]?.at ?? null,
    searched: { n: got.plan.n, of: got.plan.of },
    isCut: got.isCut,
    why: got.why,
  }
}

const BACK = [HOUR / 4, HOUR, 6 * HOUR, 24 * HOUR, null]
export async function earlier(place: Place, w: LogWorld, before: number, limit: number, query: Query, levels: readonly Level[] | null): Promise<Found> {
  for (const [i, back] of BACK.entries()) {
    const r = await search(place, w, { query, levels, from: back === null ? null : before - back, to: before - 1, previous: false, limit })
    if (r.total >= limit || i === BACK.length - 1 || r.isCut) return r
  }
  throw new LogProblem('Nothing earlier')
}

export async function reach(place: Place, w: LogWorld): Promise<number | null> {
  const p = await plan(place, w, { from: null, previous: false })
  const firsts = await Promise.all(
    p.heads.map(
      cmd =>
        new Promise<number | null>(resolve => {
          let at: number | null = null
          const proc = w.start(cmd, line => {
            if (at !== null) return
            const s = splitStamp(splitPrefix(line)?.rest ?? line)
            at = s ? (readStamp(s.stamp)?.ms ?? null) : null
            if (at !== null) proc.proc.kill('SIGTERM')
          })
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
