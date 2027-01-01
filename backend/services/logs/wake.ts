import { LEVELS, Level, type LogLine, LogLineKind, type Query, QueryError, fieldsOf, normalize, parseQuery } from '../../core/logline.ts'
import { SET_BACK_MS, steadyClock } from '../../core/steady.ts'
import type { LogHub } from './hub.ts'
import { parsePlace } from '../../core/log-place.ts'
import { SlowRegex, filterLines } from './search.ts'
import { when } from './say.ts'
import { WINDOW_MS } from './stamp.ts'
import type { StreamEvent } from './stream.ts'
import { RolloutState, type Status, Tone } from './types.ts'
import { RULE_LIMITS, WATCHER_LIMITS } from './words.ts'

export type WakeRule = { on: 'lines'; level?: Level; query?: string } | { on: 'pods' } | { on: 'digest'; everyMins: number; fields?: string[] } | { on: 'daily'; at: string }
const RuleKind = { Lines: 'lines', Pods: 'pods', Digest: 'digest', Daily: 'daily' } as const
type RuleKind = (typeof RuleKind)[keyof typeof RuleKind]
const RULE_KINDS: readonly RuleKind[] = Object.values(RuleKind)

export const WakeEventKind = { Line: 'line', Repeat: 'repeat', Pods: 'pods', Digest: 'digest', Daily: 'daily', Note: 'note' } as const
export type WakeEventKind = (typeof WakeEventKind)[keyof typeof WakeEventKind]
export type WakeEvent = { kind: WakeEventKind; at: number; place: string; text: string; line: LogLine | null; count: number; isSoft: boolean }

const MIN = 60_000
const MOST_QUEUED = 200
const MOST_KEYS = 5000
const LONGEST_HUSH = 60 * MIN
const FORGET = 2 * 60 * MIN
const MOST_SAMPLES = 5000

export const sayRule = (r: WakeRule): string => {
  if (r.on === RuleKind.Lines) return [r.level ? (r.level === Level.Error ? 'errors' : r.level === Level.Debug ? 'every line' : `${r.level} lines and worse`) : 'lines', r.query ? `matching ${r.query}` : ''].filter(Boolean).join(' ')
  if (r.on === RuleKind.Pods) return 'a pod or container that crashes, restarts or gets stuck'
  if (r.on === RuleKind.Daily) return `every day at ${r.at}`
  return `a digest every ${r.everyMins} minutes${r.fields?.length ? `, with ${r.fields.join(', ')}` : ''}`
}

export type Timing = { gather: number; hush: number; flood: number }
type Hush = { count: number; until: number; step: number; last: number; line: LogLine }
type Tally = { since: number; levels: Record<Level, number>; texts: Map<string, { text: string; n: number }>; fields: Map<string, number[]> }
type Compiled = { rule: Extract<WakeRule, { on: 'lines' }>; query: Query; levels: readonly Level[] | null; isOff: boolean }

type Mark = { seen: number; tone: Tone; isStalled: boolean }
export type Marks = { places: Record<string, Mark>; digests: Record<string, number>; step: number }
export const Ending = { Replaced: 'replaced', Ended: 'ended' } as const
export type Ending = (typeof Ending)[keyof typeof Ending]
type Taker = { wake: (events: WakeEvent[]) => void; end: (why: Ending) => void }
type Open = { close: () => void; tallies: Map<number, Tally>; status: Status | null; mark: Mark | null; problem: string | null; from: number; seen: number; openedAt: number; isCaughtUp: boolean; tailOf: () => number }
type Held = { mark?: Pick<Mark, 'tone' | 'isStalled'>; digest?: { every: number; at: number }; step?: number }

const CATCH_UP_MS = MIN
const DAY = 24 * 60 * MIN
const isRecord = (v: unknown): v is Record<string, unknown> => typeof v === 'object' && v !== null && !Array.isArray(v)
const TONES: readonly Tone[] = [Tone.Ok, Tone.Warn, Tone.Bad, Tone.Off]
export function readMarks(v: unknown): Marks | null {
  if (!isRecord(v) || !isRecord(v.places)) return null
  const places = Object.entries(v.places).flatMap(([place, m]): [string, Mark][] => (isRecord(m) && typeof m.seen === 'number' ? [[place, { seen: m.seen, tone: TONES.find(t => t === m.tone) ?? Tone.Ok, isStalled: m.isStalled === true }]] : []))
  const digests = Object.entries(isRecord(v.digests) ? v.digests : {}).filter((e): e is [string, number] => typeof e[1] === 'number')
  return { places: Object.fromEntries(places), digests: Object.fromEntries(digests), step: typeof v.step === 'number' ? v.step : 0 }
}

const freshTally = (since: number): Tally => ({ since, levels: { error: 0, warn: 0, info: 0, debug: 0 }, texts: new Map(), fields: new Map() })
const percentile = (sorted: readonly number[], p: number): number => sorted[Math.min(sorted.length - 1, Math.floor(sorted.length * p))] ?? 0
const round = (n: number): number => (Math.abs(n) >= 100 ? Math.round(n) : Math.round(n * 100) / 100)

function sayTally(t: Tally, now: number, passed: number): string {
  const from = now - (passed - t.since)
  const mins = Math.max(1 / 60, (now - from) / MIN)
  const total = LEVELS.reduce((n, l) => n + t.levels[l], 0)
  const top = [...t.texts.values()].sort((a, b) => b.n - a.n).slice(0, 5)
  const fields = [...t.fields].map(([f, list]) => {
    const s = [...list].sort((a, b) => a - b)
    return `${f}: middle ${round(percentile(s, 0.5))}, 95th percentile ${round(percentile(s, 0.95))}, ${s.length} values`
  })
  return [`${when(from, now)} to ${when(now, now)}: ${round(total / mins)} lines a minute, ${round(t.levels.error / mins)} errors a minute, ${round(t.levels.warn / mins)} warnings a minute`, ...fields, ...(top.length ? ['Most common:', ...top.map(x => `  ${x.n}× ${x.text}`)] : ['No lines at all'])].join('\n')
}

function gapEnd(lines: readonly LogLine[], from: number, tail: number): number | null {
  const by = new Map<string, { n: number; first: number }>()
  for (const l of lines) {
    if (l.kind === LogLineKind.Event) continue
    const key = `${l.pod}/${l.container}`
    const had = by.get(key)
    by.set(key, { n: (had?.n ?? 0) + 1, first: Math.min(had?.first ?? l.at, l.at) })
  }
  const gaps = [...by.values()].filter(c => tail > 0 && c.n >= tail * 0.9 && c.first > from)
  return gaps.length ? Math.max(...gaps.map(c => c.first)) : null
}

export class Watch {
  private queue: WakeEvent[] = []
  private readonly held = new WeakMap<WakeEvent, Held>()
  private readonly hushed = new Map<string, Hush>()
  private readonly open = new Map<string, Open>()
  private compiled: Compiled[] = []
  private rules: readonly WakeRule[] = []
  private digestAt = new Map<number, number>()
  private taker: Taker | null = null
  private gathering: NodeJS.Timeout | null = null
  private dropped = 0
  private lastStep: number
  private lost = 0
  private from: number
  private readonly was: Marks | null
  private owed: Marks['digests']
  private readonly hub: LogHub
  private readonly now: () => number
  private readonly passed: () => number
  private readonly timing: () => Timing

  constructor(hub: LogHub, o: { from: number; marks?: Marks | null; now: () => number; timing: () => Timing }) {
    this.hub = hub
    this.now = o.now
    this.passed = steadyClock(o.now)
    this.timing = o.timing
    this.from = o.from
    this.was = o.marks ?? null
    this.owed = this.was?.digests ?? {}
    this.lastStep = this.was ? Math.max(this.was.step, o.now() - DAY) : o.now()
  }

  private followClock(): void {
    const now = this.now()
    const lost = this.passed() - now
    const back = lost - this.lost
    if (back < SET_BACK_MS) return
    this.lost = lost
    const moved = (at: number): number => (at > now ? at - back : at)
    this.from = moved(this.from)
    for (const o of this.open.values()) Object.assign(o, { from: moved(o.from), seen: moved(o.seen) })
  }

  private tallyFrom(at: number): Tally {
    return freshTally(this.passed() - (this.now() - at))
  }

  set(reads: readonly string[], rules: readonly WakeRule[]): void {
    this.followClock()
    this.rules = rules
    this.compiled = rules.flatMap((rule): Compiled[] => (rule.on === RuleKind.Lines ? [{ rule, query: parseQuery(rule.query ?? ''), levels: rule.level ? LEVELS.slice(0, LEVELS.indexOf(rule.level) + 1) : null, isOff: false }] : []))
    const had = this.digestAt
    this.digestAt = new Map(rules.flatMap((r): [number, number][] => (r.on === RuleKind.Digest ? [[r.everyMins, had.get(r.everyMins) ?? this.owed[r.everyMins] ?? this.now() + r.everyMins * MIN]] : [])))
    this.owed = {}
    const talliesFrom = (from: number, kept?: Map<number, Tally>) => new Map([...this.digestAt.keys()].map((every): [number, Tally] => [every, kept?.get(every) ?? this.tallyFrom(from)]))
    for (const [place, o] of [...this.open]) {
      if (reads.includes(place)) {
        o.tallies = talliesFrom(this.now(), o.tallies)
        continue
      }
      o.close()
      this.open.delete(place)
    }
    for (const place of reads) {
      if (this.open.has(place)) continue
      const mark = this.hasOpened ? null : (this.was?.places[place] ?? null)
      const isMarkAhead = mark !== null && mark.seen > this.now() + WINDOW_MS
      const seen = isMarkAhead ? this.now() - 1 : mark?.seen
      const from = seen ?? (this.hasOpened ? this.now() : this.from) - 1
      const entry: Open = { close: () => {}, tallies: talliesFrom(seen ?? this.now()), status: null, mark, problem: null, from, seen: from, openedAt: this.passed(), isCaughtUp: !mark, tailOf: () => 0 }
      this.open.set(place, entry)
      if (isMarkAhead) this.add({ kind: WakeEventKind.Note, at: this.now(), place, text: `The computer’s clock was set back, so lines of ${place} from before ${when(this.now(), this.now())} may not have been checked: search_logs finds them.`, line: null, count: 1, isSoft: true })
      const { stream, close } = this.hub.open(parsePlace(place), e => this.hear(place, e))
      entry.close = close
      entry.tailOf = () => stream.tail
      entry.problem = stream.problem
      if (stream.status) this.hear(place, { type: 'status', status: stream.status })
      if (stream.lines.length) this.hear(place, { type: 'lines', lines: stream.lines })
    }
    this.hasOpened ||= this.open.size > 0
  }
  private hasOpened = false

  problems(): { place: string; problem: string }[] {
    return [...this.open].flatMap(([place, o]) => (o.problem ? [{ place, problem: o.problem }] : []))
  }

  marks(): Marks {
    this.followClock()
    const places = Object.fromEntries(
      [...this.open].map(([place, o]): [string, Mark] => {
        const held = this.queue.flatMap(e => (e.place === place && e.line ? [e.line.at - 1] : []))
        const before = this.queue.flatMap(e => (e.place === place ? (this.held.get(e)?.mark ?? []) : []))[0]
        return [place, { seen: Math.min(o.seen, ...held), ...(before ?? { tone: o.status?.tone ?? o.mark?.tone ?? Tone.Ok, isStalled: o.status ? o.status.rollout?.state === RolloutState.Stalled : (o.mark?.isStalled ?? false) }) }]
      }),
    )
    const digests = new Map(this.digestAt)
    let step = this.lastStep
    for (const e of this.queue) {
      const h = this.held.get(e)
      if (h?.digest) digests.set(h.digest.every, Math.min(h.digest.at, digests.get(h.digest.every) ?? h.digest.at))
      if (h?.step) step = Math.min(step, h.step)
    }
    return { places, digests: Object.fromEntries(digests), step }
  }

  private hear(place: string, e: StreamEvent): void {
    const entry = this.open.get(place)
    if (!entry) return
    if (e.type === 'problem') entry.problem = e.problem
    else if (e.type === 'lines') this.hearLines(place, entry, e.lines)
    else {
      this.hearStatus(place, entry, e.status)
      entry.status = e.status
    }
  }

  private get isOnPods(): boolean {
    return this.rules.some(r => r.on === RuleKind.Pods)
  }

  private hearStatus(place: string, entry: Open, now: Status): void {
    if (!this.isOnPods) return
    const old = entry.status
    const was = old ? { tone: old.tone, isStalled: old.rollout?.state === RolloutState.Stalled } : entry.mark
    const say = (text: string) => this.add({ kind: WakeEventKind.Pods, at: this.now(), place, text, line: null, count: 1, isSoft: false }, was ? { mark: { tone: was.tone, isStalled: was.isStalled } } : {})
    const pods = now.notReady.map(p => `${p.pod} (${p.say})`).join(', ')
    if (now.rollout?.state === RolloutState.Stalled && !was?.isStalled) say(`${now.say}: ${pods || 'no new pod became ready'}`)
    if (now.tone === Tone.Bad && was && was.tone !== Tone.Bad) say(pods ? `${now.say}: ${pods}` : now.say)
    if (old?.rollout && !now.rollout) this.add({ kind: WakeEventKind.Pods, at: this.now(), place, text: `Rollout of ${now.version || 'the new version'} finished: ${now.say}`, line: null, count: 1, isSoft: old.rollout.state !== RolloutState.Stalled })
  }

  private hearLines(place: string, entry: Open, all: readonly LogLine[]): void {
    this.followClock()
    const isOld = (l: LogLine): boolean => !entry.isCaughtUp && l.at > this.now() + WINDOW_MS
    const lines = all.filter(l => l.at > entry.from && !isOld(l))
    if (!entry.isCaughtUp) {
      entry.isCaughtUp = true
      const first = gapEnd(all, entry.from, entry.tailOf())
      if (first) this.add({ kind: WakeEventKind.Note, at: this.now(), place, text: `Lines of ${place} between ${when(entry.from, this.now())} and ${when(first, this.now())} came while Dominus was not running and were not checked: search_logs finds them.`, line: null, count: 1, isSoft: true })
    }
    const fields = this.rules.flatMap(r => (r.on === RuleKind.Digest ? (r.fields ?? []) : [])).slice(0, RULE_LIMITS.fields)
    for (const l of lines) {
      if (l.kind === LogLineKind.Event) {
        if (this.isOnPods && l.level === Level.Warn) this.add({ kind: WakeEventKind.Pods, at: l.at, place, text: l.text, line: l, count: 1, isSoft: false })
        continue
      }
      if (!l.head) for (const t of entry.tallies.values()) this.count(t, l, fields)
    }
    const heads = lines.filter(l => l.kind === LogLineKind.Line && !l.head)
    const hits = new Map<string, LogLine>()
    for (const c of this.compiled) {
      if (c.isOff) continue
      try {
        for (const l of filterLines(heads, c.query, c.levels)) hits.set(l.ref, l)
      } catch (err) {
        if (!(err instanceof SlowRegex)) throw err
        c.isOff = true
        this.add({ kind: WakeEventKind.Note, at: this.now(), place, text: `The rule ${c.rule.query ?? ''} takes too long to check, so it is off. Give update_watch a simpler one.`, line: null, count: 1, isSoft: false })
      }
    }
    for (const l of heads) if (hits.has(l.ref)) this.match(place, l)
    for (const l of lines) if (l.at > entry.seen) entry.seen = l.at
  }

  private count(t: Tally, l: LogLine, fields: readonly string[]): void {
    t.levels[l.level]++
    const key = normalize(l.text)
    const had = t.texts.get(key)
    if (had) had.n++
    else if (t.texts.size < MOST_KEYS) t.texts.set(key, { text: l.text.slice(0, 160), n: 1 })
    for (const f of fields) {
      const raw = fieldsOf(l)[f]
      const v = raw === undefined || raw === null || raw === '' ? Number.NaN : Number(raw)
      const list = t.fields.get(f) ?? []
      if (!Number.isFinite(v) || list.length >= MOST_SAMPLES) continue
      list.push(v)
      t.fields.set(f, list)
    }
  }

  private match(place: string, l: LogLine): void {
    const now = this.passed()
    const key = `${place} ${normalize(l.text)}`
    const had = this.hushed.get(key)
    if (had && now - had.last < FORGET) {
      had.last = now
      had.count++
      had.line = l
      if (now < had.until) return
      const count = had.count
      had.count = 0
      had.step = Math.min(had.step * 4, Math.max(LONGEST_HUSH, this.timing().hush))
      had.until = now + had.step
      this.add({ kind: WakeEventKind.Line, at: l.at, place, text: l.text, line: l, count, isSoft: false })
      return
    }
    const step = this.timing().hush
    this.hushed.delete(key)
    this.hushed.set(key, { count: 0, until: now + step, step, last: now, line: l })
    for (const old of this.hushed.keys()) {
      if (this.hushed.size <= MOST_KEYS) break
      this.hushed.delete(old)
    }
    this.add({ kind: WakeEventKind.Line, at: l.at, place, text: l.text, line: l, count: 1, isSoft: false })
  }

  private add(e: WakeEvent, held: Held = {}): void {
    this.held.set(e, held)
    if (this.queue.length >= MOST_QUEUED) {
      this.dropped++
      const line = e.kind === WakeEventKind.Line ? -1 : this.queue.findIndex(x => x.kind === WakeEventKind.Line)
      if (line < 0) return
      this.queue.splice(line, 1)
    }
    this.queue.push(e)
    this.offer()
  }

  private offer(): void {
    if (!this.taker || this.gathering || !this.queue.some(e => !e.isSoft)) return
    this.gathering = setTimeout(() => {
      this.gathering = null
      this.deliver()
    }, this.timing().gather)
  }

  private deliver(): void {
    const take = this.taker
    if (!take || !this.queue.some(e => !e.isSoft)) return
    const most = this.timing().flood
    const all = this.queue
    const room: Partial<Record<WakeEventKind, number>> = { [WakeEventKind.Line]: most, [WakeEventKind.Pods]: most }
    const sent = all.filter(e => {
      const left = room[e.kind]
      if (left === undefined) return true
      room[e.kind] = left - 1
      return left > 0
    })
    const cut = all.length - sent.length + this.dropped
    this.queue = []
    this.dropped = 0
    const now = this.now()
    for (const [key, h] of this.hushed) {
      if (h.count < 1) continue
      const [place = ''] = key.split(' ')
      if (sent.length < most) sent.push({ kind: WakeEventKind.Repeat, at: h.line.at, place, text: h.line.text, line: h.line, count: h.count, isSoft: true })
      h.count = 0
    }
    if (cut > 0) sent.push({ kind: WakeEventKind.Note, at: now, place: '', text: `${cut} more lines matched and were left out: search_logs finds them. Make the rules narrower.`, line: null, count: cut, isSoft: true })
    this.taker = null
    take.wake(sent)
  }

  take(wake: Taker['wake'], end: Taker['end'] = () => {}): () => void {
    const mine: Taker = { wake, end }
    this.taker?.end(Ending.Replaced)
    this.taker = mine
    this.offer()
    return () => {
      if (this.taker === mine) this.taker = null
    }
  }

  get isWaited(): boolean {
    return this.taker !== null
  }

  step(): void {
    this.followClock()
    const now = this.now()
    for (const [every, due] of this.digestAt) {
      const at = Math.min(due, now + every * MIN)
      this.digestAt.set(every, at)
      if (now < at || [...this.open.values()].some(o => !o.isCaughtUp && this.passed() - o.openedAt < CATCH_UP_MS)) continue
      this.digestAt.set(every, now + every * MIN)
      for (const [place, o] of this.open) {
        this.add({ kind: WakeEventKind.Digest, at: now, place, text: `${o.problem ? `This can’t be read right now: ${o.problem}\n` : ''}${sayTally(o.tallies.get(every) ?? this.tallyFrom(now), now, this.passed())}`, line: null, count: 1, isSoft: false }, { digest: { every, at } })
        o.tallies.set(every, this.tallyFrom(now))
      }
    }
    for (const r of this.rules) {
      if (r.on !== RuleKind.Daily) continue
      const [h, m] = r.at.split(':').map(Number)
      const due = new Date(now)
      due.setHours(h ?? 0, m ?? 0, 0, 0)
      const isLate = due.getTime() > now
      if (isLate) due.setDate(due.getDate() - 1)
      if (this.lastStep < due.getTime()) this.add({ kind: WakeEventKind.Daily, at: now, place: '', text: isLate ? `The ${r.at} check is late: it was due yesterday` : `It is ${r.at}`, line: null, count: 1, isSoft: false }, { step: this.lastStep })
    }
    this.lastStep = now
  }

  close(why: Ending | null = null): void {
    const taker = this.taker
    this.taker = null
    if (why) taker?.end(why)
    for (const o of this.open.values()) o.close()
    this.open.clear()
    if (this.gathering) clearTimeout(this.gathering)
    this.gathering = null
  }
}

export class RuleError extends Error {
  readonly field: string
  constructor(field: string, message: string) {
    super(message)
    this.field = field
  }
}

export function readRules(v: unknown): WakeRule[] {
  if (!Array.isArray(v)) throw new RuleError('wakeOn', 'wakeOn is a list of rules')
  if (!v.length || v.length > WATCHER_LIMITS.rules) throw new RuleError('wakeOn', `Give 1 to ${WATCHER_LIMITS.rules} rules`)
  return v.map((raw, i): WakeRule => {
    const at = `wakeOn[${i}]`
    const r = (typeof raw === 'object' && raw !== null ? raw : {}) as Record<string, unknown>
    const every = r.everyMins ?? 15
    if (typeof every !== 'number' || !Number.isInteger(every) || every < RULE_LIMITS.minMins || every > RULE_LIMITS.maxMins) throw new RuleError(`${at}.everyMins`, `everyMins is ${RULE_LIMITS.minMins} to ${RULE_LIMITS.maxMins}`)
    const fields = r.fields ?? []
    if (!Array.isArray(fields) || fields.length > RULE_LIMITS.fields || fields.some(f => typeof f !== 'string' || !f || f.length > RULE_LIMITS.field)) throw new RuleError(`${at}.fields`, `fields names up to ${RULE_LIMITS.fields} number fields, such as duration_ms`)
    const time = r.at ?? ''
    if (typeof time !== 'string') throw new RuleError(`${at}.at`, 'at is a local time such as 02:05')
    const level = LEVELS.find(l => l === r.level)
    if (r.level !== undefined && r.level !== null && !level) throw new RuleError(`${at}.level`, `level is one of ${LEVELS.join(', ')}`)
    const asked = r.query ?? ''
    if (typeof asked !== 'string' || asked.length > RULE_LIMITS.query) throw new RuleError(`${at}.query`, `query is text of at most ${RULE_LIMITS.query} characters`)
    const query = asked.trim()
    if (r.on === 'pods') return { on: 'pods' }
    if (r.on === 'daily') {
      if (!/^([01]\d|2[0-3]):[0-5]\d$/.test(time)) throw new RuleError(`${at}.at`, 'at is a local time such as 02:05')
      return { on: 'daily', at: time }
    }
    if (r.on === 'digest') return { on: 'digest', everyMins: every, ...(fields.length ? { fields: fields as string[] } : {}) }
    if (r.on !== 'lines') throw new RuleError(`${at}.on`, `on is one of ${RULE_KINDS.join(', ')}`)
    if (!level && !query) throw new RuleError(at, 'A lines rule needs a level, a query or both')
    try {
      parseQuery(query)
    } catch (err) {
      if (err instanceof QueryError) throw new RuleError(`${at}.query`, err.message)
      throw err
    }
    return { on: 'lines', ...(level ? { level } : {}), ...(query ? { query } : {}) }
  })
}
