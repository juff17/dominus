import { join } from 'node:path'
import type { Agent } from '../../agents/classify.ts'
import { num, str } from '../../core/json.ts'
import { type Logger, errorMessage } from '../../core/log.ts'
import type { LogLine } from '../../core/logline.ts'
import { watcherAgain, watcherPrompt } from '../../core/prompts/logs.ts'
import type { LogHub } from './hub.ts'
import { LogProblem } from './world.ts'
import { PlaceError, isReadable, parsePlace, sayPath, textOf } from './place.ts'
import type { Report, ReportBook } from './reports.ts'
import { fenced, lineText, when, zone } from './say.ts'
import { type Collection, DAY, centerDir, collection, linesOf } from './store.ts'
import { MOST_READS, RuleError, type Timing, Watch, type WakeEvent, type WakeRule, readRules } from './wake.ts'

export type WatcherState = 'running' | 'stopped' | 'failed'
export type Watcher = {
  id: string
  jobId: string
  session: string
  cwd: string
  prompt: string
  place: string
  name: string
  reads: string[]
  wakeOn: WakeRule[]
  quietAbout: string
  doing: string
  doingAt: number
  lines: LogLine[]
  until: number | null
  startedAt: number
  endedAt: number | null
  state: WatcherState
  why: string
  seenTo: number
  resumes: number[]
}

export const LIMITS = { prompt: 4000, name: 40, quietAbout: 160, doing: 80 } as const
const KEPT_MS = 30 * DAY
const STARTING_MS = 90_000
const GONE_MS = 20_000
const RESUMES_MS = 3600_000
const MOST_RESUMES = 3
const SEEN_EVERY_MS = 30_000
const NAME_WORDS = 5

const STATES: readonly WatcherState[] = ['running', 'stopped', 'failed']
const strings = (v: unknown): string[] => (Array.isArray(v) ? v.filter((x): x is string => typeof x === 'string') : [])
const rulesOf = (v: unknown): WakeRule[] => {
  try {
    return readRules(v)
  } catch {
    return DEFAULT_RULES
  }
}
const DEFAULT_RULES: WakeRule[] = [{ on: 'lines', level: 'error' }]

const watcherOf = (v: Record<string, unknown>): Watcher | null =>
  /^w[a-z0-9]{4,12}$/.test(str(v.id))
    ? {
        id: str(v.id),
        jobId: str(v.jobId),
        session: str(v.session),
        cwd: str(v.cwd),
        prompt: str(v.prompt),
        place: str(v.place),
        name: str(v.name),
        reads: strings(v.reads).filter(canRead),
        wakeOn: rulesOf(v.wakeOn),
        quietAbout: str(v.quietAbout),
        doing: str(v.doing),
        doingAt: num(v.doingAt),
        lines: linesOf(v.lines),
        until: num(v.until) || null,
        startedAt: num(v.startedAt),
        endedAt: num(v.endedAt) || null,
        state: STATES.find(s => s === v.state) ?? 'stopped',
        why: str(v.why),
        seenTo: num(v.seenTo),
        resumes: Array.isArray(v.resumes) ? v.resumes.map(num).filter(Boolean) : [],
      }
    : null

function canRead(text: string): boolean {
  try {
    return isReadable(parsePlace(text))
  } catch {
    return false
  }
}

type Started = { isOk: boolean; message: string; jobId?: string }
export type WatcherWorld = {
  hub: LogHub
  reports: ReportBook
  agents: () => readonly Agent[] | null
  start: (w: Pick<Watcher, 'id' | 'name' | 'cwd'>, prompt: string) => Promise<Started>
  resume: (w: Watcher, prompt: string) => Promise<string>
  close: (a: Agent) => Promise<unknown>
  command: (id: string) => string
  folder: () => string
  limit: () => number
  timing: () => Timing
  isNewLogin: boolean
  resumesAfterRestart: () => boolean
  claim: (jobId: string) => void
  now: () => number
  random: () => string
  log: Logger
  dir?: string
}

export class LimitReached extends Error {}
export type Mood = 'needs' | 'know' | 'busy' | 'calm' | 'off' | 'failed'
export type WatcherView = Omit<Watcher, 'lines' | 'seenTo' | 'resumes' | 'session' | 'cwd' | 'doingAt'> & {
  agentId: string | null
  mood: Mood
  say: string
  problems: { place: string; problem: string }[]
  newest: string | null
}
export type Patch = { name?: string; reads?: string[]; wakeOn?: WakeRule[]; quietAbout?: string; doing?: string }

const firstWords = (text: string): string => {
  const words = text.replace(/\s+/g, ' ').trim().split(' ')
  const name = words.slice(0, NAME_WORDS).join(' ')
  return name.length > LIMITS.name ? `${name.slice(0, LIMITS.name - 1).trimEnd()}…` : name
}

export type WatcherService = ReturnType<typeof watcherService>

export function watcherService(w: WatcherWorld) {
  const saved: Collection<Watcher> = collection(join(w.dir ?? centerDir(), 'watchers.json'), watcherOf, w.log)
  const watches = new Map<string, Watch>()
  const goneSince = new Map<string, number>()
  const waiting = new Set<string>()
  const busy = new Set<string>()
  let savedSeenAt = w.now()

  const agentOf = (x: Watcher): Agent | undefined => w.agents()?.find(a => (x.session !== '' && a.id === x.session) || (x.jobId !== '' && a.jobId === x.jobId))
  const running = (): Watcher[] => saved.all().filter(x => x.state === 'running')

  function watch(x: Watcher): Watch {
    let live = watches.get(x.id)
    if (!live) {
      live = new Watch(w.hub, { from: x.seenTo || x.startedAt, now: w.now, timing: w.timing })
      watches.set(x.id, live)
      live.set(x.reads, x.wakeOn)
    }
    return live
  }

  function end(x: Watcher, state: WatcherState, why: string): Watcher {
    watches.get(x.id)?.close()
    watches.delete(x.id)
    goneSince.delete(x.id)
    waiting.delete(x.id)
    w.log.info('log watcher ended', { id: x.id, state, reason: why })
    return saved.put({ ...x, state, why, doing: '', endedAt: w.now() })
  }

  async function start(o: { prompt: string; place: string; until: number | null; lines: readonly LogLine[] }): Promise<{ result: Started; watcher: Watcher | null }> {
    if (running().length >= w.limit()) throw new LimitReached(`${w.limit()} watchers are running, the most Settings allows: stop one, or raise the limit`)
    const now = w.now()
    const id = `w${w.random()}`
    const x: Watcher = {
      id,
      jobId: '',
      session: '',
      cwd: w.folder(),
      prompt: o.prompt,
      place: o.place,
      name: firstWords(o.prompt),
      reads: o.place && canRead(o.place) ? [o.place] : [],
      wakeOn: DEFAULT_RULES,
      quietAbout: '',
      doing: '',
      doingAt: 0,
      lines: [...o.lines],
      until: o.until,
      startedAt: now,
      endedAt: null,
      state: 'running',
      why: '',
      seenTo: now,
      resumes: [],
    }
    saved.put(x)
    const facts = { id, prompt: o.prompt, place: o.place, until: o.until ? when(o.until, now) : '', command: w.command(id), zone: zone(new Date(now)), picked: o.lines.length ? fenced(o.lines.slice(0, 40).map(l => lineText(l, 400, now)).join('\n')) : '' }
    const result = await w.start(x, watcherPrompt(facts))
    const after = saved.get(id)
    if (!result.isOk || !after) {
      saved.keep(y => y.id !== id)
      return { result, watcher: null }
    }
    const ready = saved.put({ ...after, jobId: result.jobId ?? '' })
    saved.keep(y => y.state === 'running' || now - (y.endedAt ?? y.startedAt) < KEPT_MS)
    watch(ready)
    w.log.info('log watcher started', { id, path: o.place, job: result.jobId, until: o.until })
    return { result, watcher: ready }
  }

  function ofAgent(a: Pick<Agent, 'id' | 'jobId'>): Watcher | undefined {
    const x = saved.all().find(y => y.session === a.id || (y.jobId !== '' && y.jobId === a.jobId))
    return x && x.session !== a.id ? saved.put({ ...x, session: a.id }) : x
  }

  async function checkReads(reads: readonly string[]): Promise<string[]> {
    if (!reads.length || reads.length > MOST_READS) throw new RuleError('reads', `Give 1 to ${MOST_READS} places`)
    const places = [...new Set(reads)].map(text => {
      try {
        return parsePlace(text)
      } catch (err) {
        throw new RuleError('reads', errorMessage(err))
      }
    })
    const wrong: string[] = []
    await Promise.all(
      places.map(async place => {
        if (!isReadable(place)) {
          const inside = await w.hub.choices(place)
          wrong.push(`${textOf(place)} holds more than one service. Name the ones to read: ${inside.choices.slice(0, 40).map(c => c.path).join(', ') || inside.problem || 'none found'}`)
          return
        }
        try {
          await w.hub.details(place, { pods: false, events: false, find: '' })
        } catch (err) {
          if (!(err instanceof LogProblem || err instanceof PlaceError)) throw err
          wrong.push(`${sayPath(place.path)}: ${err.message}`)
        }
      }),
    )
    if (wrong.length) throw new RuleError('reads', wrong.join('. '))
    return places.map(textOf)
  }

  async function update(x: Watcher, p: Patch): Promise<Watcher> {
    const reads = p.reads ? await checkReads(p.reads) : undefined
    const now = saved.get(x.id) ?? x
    const next = saved.put({
      ...now,
      ...(p.name !== undefined ? { name: p.name } : {}),
      ...(reads ? { reads } : {}),
      ...(p.wakeOn ? { wakeOn: p.wakeOn } : {}),
      ...(p.quietAbout !== undefined ? { quietAbout: p.quietAbout } : {}),
      ...(p.doing !== undefined ? { doing: p.doing, doingAt: w.now() } : {}),
    })
    if (next.state === 'running' && (reads || p.wakeOn)) watch(next).set(next.reads, next.wakeOn)
    return next
  }

  const moodOf = (x: Watcher, a: Agent | undefined, open: readonly Report[]): Mood => {
    if (x.state === 'failed') return 'failed'
    if (x.state === 'stopped') return 'off'
    if (open.some(r => r.kind === 'needs_you')) return 'needs'
    if (x.doing || a?.state === 'working' || !x.jobId) return 'busy'
    if (open.some(r => r.kind === 'worth_knowing' && !r.isSeen)) return 'know'
    return 'calm'
  }
  const SAY: Record<Mood, string> = { needs: 'Needs you', know: 'Worth a look', busy: 'Looking into something', calm: 'All quiet', off: 'Stopped', failed: 'Failed' }

  function view(x: Watcher): WatcherView {
    const a = agentOf(x)
    const mine = w.reports.of(x.id)
    const mood = moodOf(x, a, mine.filter(r => r.state === 'open'))
    const { lines: _l, seenTo: _s, resumes: _r, session: _i, cwd: _c, doingAt: _d, ...shown } = x
    const isNew = x.state === 'running' && w.now() - x.startedAt < STARTING_MS && !x.session
    return { ...shown, agentId: a?.id ?? null, mood, say: x.why && x.state !== 'running' ? x.why : mood === 'busy' ? x.doing || (isNew ? 'Starting' : SAY.busy) : SAY[mood], problems: watches.get(x.id)?.problems() ?? [], newest: mine.at(-1)?.id ?? null }
  }

  async function resumeOne(x: Watcher, why: string): Promise<void> {
    if (busy.has(x.id)) return
    busy.add(x.id)
    try {
      const now = w.now()
      const recent = x.resumes.filter(at => now - at < RESUMES_MS)
      if (recent.length >= MOST_RESUMES) {
        end(x, 'failed', 'Its session kept ending')
        return
      }
      const err = await w.resume(x, watcherAgain(why, w.command(x.id)))
      const after = saved.get(x.id)
      if (!after) return
      saved.put({ ...after, resumes: [...recent, now] })
      waiting.delete(x.id)
      goneSince.delete(x.id)
      if (err) w.log.warn('log watcher not resumed', { id: x.id, job: x.jobId, err })
      else w.log.info('log watcher resumed', { id: x.id, job: x.jobId })
    } finally {
      busy.delete(x.id)
    }
  }

  async function step(): Promise<void> {
    const agents = w.agents()
    const now = w.now()
    for (const x of running()) {
      if (!x.jobId) {
        if (now - x.startedAt > STARTING_MS) end(x, 'failed', 'It didn’t start')
        continue
      }
      const live = watch(x)
      live.step()
      if (!agents) continue
      const a = agentOf(x)
      const isLive = a && !a.stopped
      if (x.until && now >= x.until) {
        end(x, 'stopped', 'It ran until you said')
        if (isLive) await w.close(a).catch((err: unknown) => w.log.warn('log watcher not closed', { id: x.id, err: errorMessage(err) }))
        continue
      }
      if (isLive) {
        goneSince.delete(x.id)
        if (x.session !== a.id) saved.put({ ...x, session: a.id })
        if (x.doing && a.state !== 'working' && now - x.doingAt > 3000) saved.put({ ...(saved.get(x.id) ?? x), doing: '' })
        continue
      }
      if (waiting.has(x.id)) {
        await resumeOne(x, 'The computer restarted.')
        continue
      }
      const since = goneSince.get(x.id) ?? now
      goneSince.set(x.id, since)
      if (now - since < GONE_MS || now - x.startedAt < STARTING_MS) continue
      if (!a) end(x, 'stopped', 'Its session was stopped')
      else if (a.failed) end(x, 'failed', 'Its session failed')
      else await resumeOne(x, 'Claude Code closed this session while it was idle.')
    }
    if (now - savedSeenAt < SEEN_EVERY_MS) return
    savedSeenAt = now
    for (const [id, live] of watches) {
      const x = saved.get(id)
      if (x && live.seenTo > x.seenTo) saved.put({ ...x, seenTo: live.seenTo })
    }
  }

  for (const x of running()) {
    if (!w.isNewLogin) continue
    if (!w.resumesAfterRestart()) {
      end(x, 'stopped', 'The computer restarted')
      continue
    }
    waiting.add(x.id)
    try {
      w.claim(x.jobId)
    } catch (err) {
      w.log.warn('restart not marked', { id: x.jobId, err: errorMessage(err) })
    }
  }

  return {
    start,
    update,
    step,
    ofAgent,
    get: (id: string) => saved.get(id),
    views: (): WatcherView[] => saved.all().map(view),
    view,
    limit: () => w.limit(),
    take: (x: Watcher, taker: (events: WakeEvent[]) => void): (() => void) => watch(x).take(taker),
    closed: (agentId: string, jobId: string | null): void => {
      const x = running().find(y => y.session === agentId || (jobId !== null && y.jobId === jobId))
      if (x) end(x, 'stopped', 'You stopped it')
    },
    version: (): unknown => [saved.version(), running().map(x => [x.id, view(x).mood, view(x).say, view(x).problems])],
    close: () => {
      for (const live of watches.values()) live.close()
      watches.clear()
    },
  }
}
