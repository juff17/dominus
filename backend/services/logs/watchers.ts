import { join } from 'node:path'
import { type Agent, AgentState } from '../../agents/classify.ts'
import { CoderId } from '../../agents/coders/coder.ts'
import { num, str } from '../../core/json.ts'
import { Level, type Logger, errorMessage } from '../../core/log.ts'
import type { LogLine } from '../../core/logline.ts'
import { watcherAgain, watcherPrompt, watcherTakeOver } from '../../core/prompts/logs.ts'
import type { LogHub } from './hub.ts'
import { LogProblem } from './world.ts'
import { PlaceError, isReadable, parsePlace, sayPath, textOf } from '../../core/log-place.ts'
import { type Report, type ReportBook, ReportState, changedAt } from './reports.ts'
import { fenced, lineText, when, zone } from './say.ts'
import { type Collection, DAY, centerDir, collection, linesOf } from './store.ts'
import { type Mood, type Seen, moodOf, sayOf } from './watcher-view.ts'
import { Ending, MOST_READS, type Marks, RuleError, type Timing, type WakeEvent, type WakeRule, Watch, readMarks, readRules, sayRule } from './wake.ts'

export const WatcherState = { Running: 'running', Stopped: 'stopped', Failed: 'failed' } as const
export type WatcherState = (typeof WatcherState)[keyof typeof WatcherState]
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
  marks: Marks | null
  blindNote: string
  resumes: number[]
}

export const LIMITS = { prompt: 4000, name: 40, quietAbout: 160, doing: 80 } as const
const KEPT_MS = 30 * DAY
const STARTING_MS = 90_000
const GONE_MS = 20_000
const RESUMES_MS = 3600_000
const MOST_RESUMES = 3
const UNMET_GONE_MS = 120_000
const UNWAITED_MS = 60_000
const BLIND_MS = 3 * 60_000
const CLOSING_MS = 10 * 60_000
const ORPHAN_MS = 5 * 60_000
const PICKED_MOST = 40
const SEEN_EVERY_MS = 30_000
const NAME_WORDS = 5

const STATES: readonly WatcherState[] = [WatcherState.Running, WatcherState.Stopped, WatcherState.Failed]
const strings = (v: unknown): string[] => (Array.isArray(v) ? v.filter((x): x is string => typeof x === 'string') : [])
const rulesOf = (id: string, v: unknown, log: Pick<Logger, 'warn'>): WakeRule[] => {
  try {
    return readRules(v)
  } catch (err) {
    log.warn('saved wake rules unreadable', { id, err: errorMessage(err) })
    return DEFAULT_RULES
  }
}
const readsOf = (id: string, v: unknown, log: Pick<Logger, 'warn'>): string[] =>
  strings(v).filter(place => {
    const problem = placeProblem(place)
    if (problem) log.warn('saved place unreadable', { id, place, err: problem })
    return !problem
  })
const DEFAULT_RULES: WakeRule[] = [{ on: 'lines', level: Level.Error }]

const watcherOf = (log: Pick<Logger, 'warn'>) => (v: Record<string, unknown>): Watcher | null =>
  /^w[a-z0-9]{4,12}$/.test(str(v.id))
    ? {
        id: str(v.id),
        jobId: str(v.jobId),
        session: str(v.session),
        cwd: str(v.cwd),
        prompt: str(v.prompt),
        place: str(v.place),
        name: str(v.name),
        reads: readsOf(str(v.id), v.reads, log),
        wakeOn: rulesOf(str(v.id), v.wakeOn, log),
        quietAbout: str(v.quietAbout),
        doing: str(v.doing),
        doingAt: num(v.doingAt),
        lines: linesOf(v.lines),
        until: num(v.until) || null,
        startedAt: num(v.startedAt),
        endedAt: num(v.endedAt) || null,
        state: STATES.find(s => s === v.state) ?? WatcherState.Stopped,
        why: str(v.why),
        marks: readMarks(v.marks),
        blindNote: str(v.blindNote),
        resumes: Array.isArray(v.resumes) ? v.resumes.map(num).filter(Boolean) : [],
      }
    : null

function placeProblem(text: string): string | null {
  try {
    return isReadable(parsePlace(text)) ? null : 'It names no service to read'
  } catch (err) {
    return errorMessage(err)
  }
}

type Started = { isOk: boolean; message: string; jobId?: string; isHeld?: boolean }
export type WatcherWorld = {
  hub: LogHub
  reports: ReportBook
  agents: () => readonly Agent[] | null
  start: (w: Pick<Watcher, 'id' | 'name' | 'cwd'>, prompt: string, again: () => Promise<Started>) => Promise<Started>
  resume: (w: Watcher, prompt: string, again: () => Promise<Started>) => Promise<Started>
  isAntigravity: (session: string) => boolean
  dropHold: (w: Watcher) => void
  isHeld: (w: Watcher) => boolean
  isTrusted: (dir: string) => boolean
  close: (a: Agent) => Promise<{ isOk: boolean; message: string }>
  note: (w: Watcher, title: string, message: string) => string
  dropNote: (id: string) => void
  command: (id: string) => string
  folder: () => string
  limit: () => number
  timing: () => Timing
  isNewLogin: boolean
  isCut: (session: string) => boolean
  resumesAfterRestart: () => boolean
  claim: (jobId: string) => void
  now: () => number
  random: () => string
  log: Logger
  dir?: string
}

export class LimitReached extends Error {}
export type WatcherView = Omit<Watcher, 'lines' | 'marks' | 'blindNote' | 'resumes' | 'session' | 'cwd' | 'doingAt'> & {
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
  const saved: Collection<Watcher> = collection(join(w.dir ?? centerDir(), 'watchers.json'), watcherOf(w.log), w.log)
  const watches = new Map<string, Watch>()
  const goneSince = new Map<string, number>()
  const waiting = new Set<string>()
  const busy = new Set<string>()
  const met = new Set<string>()
  const unwaitedSince = new Map<string, number>()
  const blind = new Map<string, number>()
  const held = new Map<string, Watcher>()
  const orphans = new Map<string, number>()
  let savedSeenAt = w.now()

  const agentOf = (x: Watcher): Agent | undefined => w.agents()?.find(a => (x.session !== '' && a.id === x.session) || (x.jobId !== '' && a.jobId === x.jobId))
  const promptOf = (x: Watcher, left = 0): string => {
    const now = w.now()
    const picked = [...x.lines.map(l => lineText(l, 400, now)), ...(left > 0 ? [`(${left} more picked lines left out)`] : [])]
    return watcherPrompt({ id: x.id, prompt: x.prompt, place: x.place, until: x.until ? when(x.until, now) : '', command: w.command(x.id), zone: zone(new Date(now)), picked: x.lines.length ? fenced(picked.join('\n')) : '' })
  }
  const running = (): Watcher[] => saved.all().filter(x => x.state === WatcherState.Running)

  function watch(x: Watcher): Watch {
    let live = watches.get(x.id)
    if (!live) {
      live = new Watch(w.hub, { from: x.startedAt, marks: x.marks, now: w.now, timing: w.timing })
      watches.set(x.id, live)
      live.set(x.reads, x.wakeOn)
    }
    return live
  }

  function see(id: string): void {
    blind.delete(id)
    const x = saved.get(id)
    if (!x?.blindNote) return
    w.dropNote(x.blindNote)
    saved.put({ ...x, blindNote: '' })
  }

  function leftRunning(jobId: string | undefined): void {
    if (jobId) orphans.set(jobId, w.now())
  }

  async function closeOrphans(agents: readonly Agent[] | null): Promise<void> {
    for (const [jobId, at] of orphans) {
      const a = agents?.find(x => x.jobId === jobId)
      if (a && !a.stopped) {
        const r = await w.close(a)
        if (r.isOk) orphans.delete(jobId)
        else w.log.debug('left session not closed yet', { id: jobId, err: r.message })
      } else if (a?.stopped) orphans.delete(jobId)
      if (w.now() - at > ORPHAN_MS) orphans.delete(jobId)
    }
  }

  function end(x: Watcher, state: WatcherState, why: string, isAsked = false): Watcher {
    watches.get(x.id)?.close(Ending.Ended)
    watches.delete(x.id)
    goneSince.delete(x.id)
    unwaitedSince.delete(x.id)
    waiting.delete(x.id)
    met.delete(x.id)
    const wasHeld = held.get(x.id)
    if (wasHeld) {
      held.delete(x.id)
      w.dropHold(wasHeld)
    }
    see(x.id)
    w.log[state === WatcherState.Failed ? 'error' : 'info']('log watcher ended', { id: x.id, state, reason: why })
    if (!isAsked) w.note(x, `${x.name} stopped watching`, `${why}. Start it again from Logs, Watchers.`)
    return saved.put({ ...(saved.get(x.id) ?? x), state, why, doing: '', endedAt: w.now() })
  }

  async function start(o: { prompt: string; place: string; until: number | null; lines: readonly LogLine[] }): Promise<{ result: Started; watcher: Watcher | null }> {
    const again = async (): Promise<Started> => {
      if (o.until && w.now() >= o.until) return { isOk: false, message: 'Its end time has passed: start it again from Logs' }
      try {
        return (await start(o)).result
      } catch (err) {
        if (err instanceof LimitReached) return { isOk: false, message: err.message }
        throw err
      }
    }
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
      reads: o.place && !placeProblem(o.place) ? [o.place] : [],
      wakeOn: DEFAULT_RULES,
      quietAbout: '',
      doing: '',
      doingAt: 0,
      lines: o.lines.slice(0, PICKED_MOST),
      until: o.until,
      startedAt: now,
      endedAt: null,
      state: WatcherState.Running,
      why: '',
      marks: null,
      blindNote: '',
      resumes: [],
    }
    saved.put(x)
    const result = await w.start(x, promptOf(x, o.lines.length - x.lines.length), again)
    const after = saved.get(id)
    if (!result.isOk || !after || after.state !== WatcherState.Running) {
      if (result.isOk) leftRunning(result.jobId)
      if (!after || after.state === WatcherState.Running) saved.keep(y => y.id !== id)
      return { result: result.isOk ? { isOk: false, message: after?.why || 'It ended while it started' } : result, watcher: null }
    }
    const ready = saved.put({ ...after, jobId: result.jobId ?? '' })
    saved.keep(y => y.state === WatcherState.Running || now - (y.endedAt ?? y.startedAt) < KEPT_MS)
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
    if (next.state !== WatcherState.Running || !(reads || p.wakeOn)) return next
    const live = watch(next)
    live.set(next.reads, next.wakeOn)
    return saved.put({ ...next, marks: live.marks() })
  }

  const isWaited = (x: Watcher): boolean => watches.get(x.id)?.isWaited ?? false
  const problemsOf = (x: Watcher) => watches.get(x.id)?.problems() ?? []
  function view(x: Watcher): WatcherView {
    const a = agentOf(x)
    const mine = w.reports.of(x.id)
    const open = mine.filter(r => r.state === ReportState.Open)
    const facts: Seen = { agent: a, open, problems: problemsOf(x), isWaited: isWaited(x), isHeld: held.has(x.id), isStarting: !x.session && w.now() - x.startedAt < STARTING_MS }
    const mood = moodOf(x, facts)
    const { lines: _l, marks: _s, blindNote: _b, resumes: _r, session: _i, cwd: _c, doingAt: _d, ...shown } = x
    return { ...shown, agentId: a?.id ?? null, mood, say: sayOf(x, facts, mood), problems: problemsOf(x), newest: mine.reduce<Report | undefined>((a, r) => (a && changedAt(a) > changedAt(r) ? a : r), undefined)?.id ?? null }
  }

  async function resumeOne(id: string, why: string): Promise<Started> {
    const x = saved.get(id)
    if (!x || x.state !== WatcherState.Running) return { isOk: false, message: `${x?.name ?? 'That watcher'} has ended: start it again from Logs` }
    if (x.until && w.now() >= x.until) return { isOk: false, message: `${x.name} has reached its end time` }
    if (busy.has(id)) return { isOk: false, message: 'It is being resumed already' }
    busy.add(id)
    try {
      const now = w.now()
      const recent = x.resumes.filter(at => now - at < RESUMES_MS)
      if (recent.length >= MOST_RESUMES) {
        end(x, WatcherState.Failed, x.why || 'Its session kept ending')
        return { isOk: false, message: 'Its session kept ending' }
      }
      const again = async (): Promise<Started> => (held.delete(id) ? resumeOne(id, why) : { isOk: true, message: '' })
      const old = agentOf(x)
      const isMoving = old?.coder !== undefined || w.isAntigravity(x.session)
      const r = isMoving ? await w.start(x, [promptOf(x), '', watcherTakeOver(x.reads, x.wakeOn.map(sayRule), x.quietAbout)].join('\n'), again) : await w.resume(x, watcherAgain(why, w.command(id)), again)
      if (isMoving && r.isOk && old) await shut(x, old)
      waiting.delete(id)
      goneSince.delete(id)
      unwaitedSince.delete(id)
      const after = saved.get(id)
      if (after?.state !== WatcherState.Running) {
        if (r.isOk) leftRunning(r.jobId)
        return { isOk: false, message: `${x.name} has ended` }
      }
      if (r.isHeld) {
        held.set(id, after)
        saved.put({ ...after, why: r.message })
        w.log.info('log watcher waits for trust', { id, path: x.cwd })
        return r
      }
      saved.put({ ...after, jobId: r.jobId || after.jobId, ...(isMoving && r.isOk ? { session: '' } : {}), resumes: [...recent, now], why: r.isOk ? '' : `Its session could not be resumed: ${r.message}` })
      if (r.isOk) w.log.info('log watcher resumed', { id, job: r.jobId, reason: why, ...(isMoving ? { from: CoderId.Antigravity } : {}) })
      else w.log.warn('log watcher not resumed', { id, job: x.jobId, err: r.message })
      return r
    } finally {
      busy.delete(id)
    }
  }

  async function shut(x: Watcher, a: Agent): Promise<boolean> {
    const r = await w.close(a)
    if (!r.isOk) w.log.warn('log watcher not closed', { id: x.id, agent: a.id, err: r.message })
    return r.isOk
  }

  function lookForBlind(x: Watcher, live: Watch): void {
    const [problem] = live.problems()
    if (!problem) {
      see(x.id)
      return
    }
    const since = blind.get(x.id) ?? w.now()
    blind.set(x.id, since)
    if (x.blindNote || w.now() - since < BLIND_MS) return
    const note = w.note(x, `${x.name} can’t read ${sayPath(parsePlace(problem.place).path)}`, problem.problem)
    saved.put({ ...(saved.get(x.id) ?? x), blindNote: note })
    w.log.warn('log watcher can not read', { id: x.id, path: problem.place, err: problem.problem })
  }

  async function stepOne(id: string, agents: readonly Agent[] | null): Promise<void> {
    const x = saved.get(id)
    if (!x || x.state !== WatcherState.Running || busy.has(id)) return
    const now = w.now()
    if (x.until && now >= x.until && held.has(id)) {
      end(x, WatcherState.Stopped, 'It ran until you said', true)
      return
    }
    if (held.has(id)) {
      watch(x).step()
      if (w.isHeld(held.get(id) ?? x)) return
      held.delete(id)
      if (w.isTrusted(x.cwd)) await resumeOne(id, 'Its folder is trusted now.')
      else end(x, WatcherState.Stopped, 'Its start was dismissed on the Board', true)
      return
    }
    if (!x.jobId) {
      if (now - x.startedAt > STARTING_MS) end(x, WatcherState.Failed, 'It didn’t start')
      return
    }
    const a = agentOf(x)
    const isLive = a !== undefined && !a.stopped
    const isFresh = now - Math.max(x.startedAt, ...x.resumes) < STARTING_MS
    if (x.until && now >= x.until) {
      watches.get(id)?.close(Ending.Ended)
      if (!agents || (isLive && a.state === AgentState.Working) || (!isLive && isFresh)) return
      if (isLive && !(await shut(x, a)) && a.state !== AgentState.Needs && now - x.until < CLOSING_MS) return
      const after = saved.get(id)
      if (after?.state === WatcherState.Running) end(after, WatcherState.Stopped, 'It ran until you said', true)
      return
    }
    const live = watch(x)
    live.step()
    lookForBlind(x, live)
    if (!agents) return
    if (isLive) {
      met.add(id)
      waiting.delete(id)
      goneSince.delete(id)
      const isDoneDoing = x.doing !== '' && a.state !== AgentState.Working && now - x.doingAt > 3000
      if (x.session !== a.id || isDoneDoing) saved.put({ ...(saved.get(id) ?? x), session: a.id, ...(isDoneDoing ? { doing: '' } : {}) })
      if (live.isWaited || a.state === AgentState.Working || a.state === AgentState.Needs || w.isCut(a.id)) {
        unwaitedSince.delete(id)
        return
      }
      const since = unwaitedSince.get(id) ?? now
      unwaitedSince.set(id, since)
      if (now - since < UNWAITED_MS || isFresh) return
      w.log.warn('log watcher is not waiting', { id, agent: a.id })
      if (await shut(x, a)) await resumeOne(id, 'Your turn ended without the waiting command running, so nothing was being watched.')
      else if (now - since > UNWAITED_MS + CLOSING_MS) end(x, WatcherState.Failed, 'It stopped waiting, and its session could not be stopped to start it again')
      return
    }
    if (waiting.has(id)) {
      await resumeOne(id, 'The computer restarted.')
      return
    }
    if (x.session && w.isCut(x.session)) return
    const since = goneSince.get(id) ?? now
    goneSince.set(id, since)
    if (now - since < (a || met.has(id) ? GONE_MS : UNMET_GONE_MS) || isFresh) return
    if (!a) end(x, WatcherState.Stopped, 'Its session is gone')
    else if (a.failed) end(x, WatcherState.Failed, 'Its session failed')
    else await resumeOne(id, 'Claude Code closed this session while it was idle.')
  }

  function keepMarks(isDue = false): void {
    savedSeenAt = w.now()
    for (const [id, live] of watches) {
      const x = saved.get(id)
      if (!x || x.state !== WatcherState.Running) continue
      const marks = live.marks()
      if (isDue || JSON.stringify({ ...marks, step: 0 }) !== JSON.stringify({ ...x.marks, step: 0 }) || marks.step - (x.marks?.step ?? 0) > 10 * SEEN_EVERY_MS) saved.put({ ...x, marks })
    }
  }

  async function step(): Promise<void> {
    for (const { id } of running()) await stepOne(id, w.agents())
    await closeOrphans(w.agents())
    if (w.now() - savedSeenAt >= SEEN_EVERY_MS) keepMarks()
  }

  if (saved.isBroken) w.note({ session: '' } as Watcher, 'Couldn’t read your log watchers', 'Their saved file is broken, so none of them is watching. The next change keeps the old file beside it, named watchers.json.broken and the time.')
  for (const x of running()) {
    if (!w.isNewLogin) continue
    if (!w.resumesAfterRestart()) {
      end(x, WatcherState.Stopped, 'The computer restarted')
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
    take: (x: Watcher, wake: (events: WakeEvent[]) => void, ended: (why: Ending) => void): (() => void) =>
      watch(x).take(events => {
        wake(events)
        keepMarks(true)
      }, ended),
    isOver: (x: Watcher): boolean => x.state !== WatcherState.Running || (x.until !== null && w.now() >= x.until),
    closed: (agentId: string, jobId: string | null): void => {
      const x = running().find(y => y.session === agentId || (jobId !== null && y.jobId === jobId))
      if (x) end(x, WatcherState.Stopped, 'You stopped it', true)
    },
    version: (): unknown => [saved.version(), running().map(x => [x.id, view(x).mood, view(x).say, view(x).problems])],
    close: () => {
      keepMarks(true)
      for (const live of watches.values()) live.close()
      watches.clear()
    },
  }
}
