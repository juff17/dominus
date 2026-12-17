import { LEVELS, type Level, type LogLine, type Query, QueryError, fieldsOf, normalize, parseQuery } from '../../core/logline.ts'
import type { LogHub } from './hub.ts'
import { parsePlace } from './place.ts'
import { SlowRegex, filterLines } from './search.ts'
import { when } from './say.ts'
import type { StreamEvent } from './stream.ts'
import type { Status } from './types.ts'

export type WakeRule = { on: 'lines'; level?: Level; query?: string } | { on: 'pods' } | { on: 'digest'; everyMins: number; fields?: string[] } | { on: 'daily'; at: string }
export const RULE_KINDS = ['lines', 'pods', 'digest', 'daily'] as const
export const MOST_RULES = 10
export const MOST_READS = 12

export type WakeEvent = { kind: 'line' | 'repeat' | 'pods' | 'digest' | 'daily' | 'note'; at: number; place: string; text: string; line: LogLine | null; count: number; isSoft: boolean }

const MIN = 60_000
const MOST_QUEUED = 200
const MOST_KEYS = 5000
const LONGEST_HUSH = 60 * MIN
const FORGET = 2 * 60 * MIN
const MOST_SAMPLES = 5000
const MOST_FIELDS = 3

export const sayRule = (r: WakeRule): string => {
  if (r.on === 'lines') return [r.level ? (r.level === 'error' ? 'errors' : r.level === 'debug' ? 'every line' : `${r.level} lines and worse`) : 'lines', r.query ? `matching ${r.query}` : ''].filter(Boolean).join(' ')
  if (r.on === 'pods') return 'a pod or container that crashes, restarts or gets stuck'
  if (r.on === 'daily') return `every day at ${r.at}`
  return `a digest every ${r.everyMins} minutes${r.fields?.length ? `, with ${r.fields.join(', ')}` : ''}`
}

export type Timing = { gather: number; hush: number; flood: number }
type Hush = { count: number; until: number; step: number; last: number; line: LogLine }
type Tally = { from: number; levels: Record<Level, number>; texts: Map<string, { text: string; n: number }>; fields: Map<string, number[]> }
type Compiled = { rule: Extract<WakeRule, { on: 'lines' }>; query: Query; levels: readonly Level[] | null; isOff: boolean }

const freshTally = (from: number): Tally => ({ from, levels: { error: 0, warn: 0, info: 0, debug: 0 }, texts: new Map(), fields: new Map() })
const percentile = (sorted: readonly number[], p: number): number => sorted[Math.min(sorted.length - 1, Math.floor(sorted.length * p))] ?? 0
const round = (n: number): number => (Math.abs(n) >= 100 ? Math.round(n) : Math.round(n * 100) / 100)

export function sayTally(t: Tally, now: number): string {
  const mins = Math.max(1 / 60, (now - t.from) / MIN)
  const total = LEVELS.reduce((n, l) => n + t.levels[l], 0)
  const top = [...t.texts.values()].sort((a, b) => b.n - a.n).slice(0, 5)
  const fields = [...t.fields].map(([f, list]) => {
    const s = [...list].sort((a, b) => a - b)
    return `${f}: middle ${round(percentile(s, 0.5))}, 95th percentile ${round(percentile(s, 0.95))}, ${s.length} values`
  })
  return [`${when(t.from, now)} to ${when(now, now)}: ${round(total / mins)} lines a minute, ${round(t.levels.error / mins)} errors a minute, ${round(t.levels.warn / mins)} warnings a minute`, ...fields, ...(top.length ? ['Most common:', ...top.map(x => `  ${x.n}× ${x.text}`)] : ['No lines at all'])].join('\n')
}

export class Watch {
  private queue: WakeEvent[] = []
  private readonly hushed = new Map<string, Hush>()
  private readonly open = new Map<string, { close: () => void; tally: Tally; status: Status | null; problem: string | null }>()
  private compiled: Compiled[] = []
  private rules: readonly WakeRule[] = []
  private digestAt = new Map<number, number>()
  private taker: ((events: WakeEvent[]) => void) | null = null
  private gathering: NodeJS.Timeout | null = null
  private dropped = 0
  private lastStep: number
  seenTo: number
  private readonly hub: LogHub
  private readonly now: () => number
  private readonly timing: () => Timing

  constructor(hub: LogHub, o: { from: number; now: () => number; timing: () => Timing }) {
    this.hub = hub
    this.now = o.now
    this.timing = o.timing
    this.seenTo = o.from
    this.lastStep = o.now()
  }

  set(reads: readonly string[], rules: readonly WakeRule[]): void {
    this.rules = rules
    this.compiled = rules.flatMap((rule): Compiled[] => (rule.on === 'lines' ? [{ rule, query: parseQuery(rule.query ?? ''), levels: rule.level ? LEVELS.slice(0, LEVELS.indexOf(rule.level) + 1) : null, isOff: false }] : []))
    this.digestAt = new Map(rules.flatMap((r): [number, number][] => (r.on === 'digest' ? [[r.everyMins, this.now() + r.everyMins * MIN]] : [])))
    for (const [place, o] of [...this.open]) {
      if (reads.includes(place)) continue
      o.close()
      this.open.delete(place)
    }
    for (const place of reads) {
      if (this.open.has(place)) continue
      const entry = { close: () => {}, tally: freshTally(this.now()), status: null as Status | null, problem: null as string | null }
      this.open.set(place, entry)
      const { stream, close } = this.hub.open(parsePlace(place), e => this.hear(place, e))
      entry.close = close
      entry.status = stream.status
      entry.problem = stream.problem
      if (stream.lines.length) this.hear(place, { type: 'lines', lines: stream.lines })
    }
  }

  problems(): { place: string; problem: string }[] {
    return [...this.open].flatMap(([place, o]) => (o.problem ? [{ place, problem: o.problem }] : []))
  }

  private hear(place: string, e: StreamEvent): void {
    const entry = this.open.get(place)
    if (!entry) return
    if (e.type === 'problem') entry.problem = e.problem
    else if (e.type === 'status') this.hearStatus(place, entry.status, e.status)
    else this.hearLines(place, entry.tally, e.lines)
    if (e.type === 'status') entry.status = e.status
  }

  private get isOnPods(): boolean {
    return this.rules.some(r => r.on === 'pods')
  }

  private hearStatus(place: string, was: Status | null, now: Status): void {
    if (!this.isOnPods) return
    const say = (text: string) => this.add({ kind: 'pods', at: this.now(), place, text, line: null, count: 1, isSoft: false })
    if (now.rollout?.state === 'stalled' && was?.rollout?.state !== 'stalled') say(`${now.say}: ${now.notReady.map(p => `${p.pod} (${p.say})`).join(', ') || 'no new pod became ready'}`)
    if (now.tone === 'bad' && was && was.tone !== 'bad') say(`${now.say}: ${now.notReady.map(p => `${p.pod} (${p.say})`).join(', ')}`)
    if (was?.rollout && !now.rollout) this.add({ kind: 'pods', at: this.now(), place, text: `Rollout of ${now.version || 'the new version'} finished: ${now.say}`, line: null, count: 1, isSoft: was.rollout.state !== 'stalled' })
  }

  private hearLines(place: string, tally: Tally, all: readonly LogLine[]): void {
    const lines = all.filter(l => l.at > this.seenTo - 5 * MIN && l.at >= this.startedFor(place))
    const fields = this.rules.flatMap(r => (r.on === 'digest' ? (r.fields ?? []) : [])).slice(0, MOST_FIELDS)
    const hasDigest = this.digestAt.size > 0
    for (const l of lines) {
      if (l.kind === 'event') {
        if (this.isOnPods && l.level === 'warn') this.add({ kind: 'pods', at: l.at, place, text: l.text, line: l, count: 1, isSoft: false })
        continue
      }
      if (hasDigest && !l.head) this.count(tally, l, fields)
    }
    const heads = lines.filter(l => l.kind === 'line' && !l.head)
    const hits = new Map<string, LogLine>()
    for (const c of this.compiled) {
      if (c.isOff) continue
      try {
        for (const l of filterLines(heads, c.query, c.levels)) hits.set(l.ref, l)
      } catch (err) {
        if (!(err instanceof SlowRegex)) throw err
        c.isOff = true
        this.add({ kind: 'note', at: this.now(), place, text: `The rule ${c.rule.query ?? ''} takes too long to check, so it is off. Give update_watch a simpler one.`, line: null, count: 1, isSoft: false })
      }
    }
    for (const l of heads) if (hits.has(l.ref)) this.match(place, l)
    const newest = lines.at(-1)?.at
    if (newest && newest > this.seenTo) this.seenTo = newest
  }

  private readonly startedAt = new Map<string, number>()
  private startedFor(place: string): number {
    const at = this.startedAt.get(place)
    if (at !== undefined) return at
    this.startedAt.set(place, this.seenTo)
    return this.seenTo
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
    const now = this.now()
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
      this.add({ kind: 'line', at: l.at, place, text: l.text, line: l, count, isSoft: false })
      return
    }
    const step = this.timing().hush
    this.hushed.delete(key)
    this.hushed.set(key, { count: 0, until: now + step, step, last: now, line: l })
    for (const old of this.hushed.keys()) {
      if (this.hushed.size <= MOST_KEYS) break
      this.hushed.delete(old)
    }
    this.add({ kind: 'line', at: l.at, place, text: l.text, line: l, count: 1, isSoft: false })
  }

  private add(e: WakeEvent): void {
    if (this.queue.length >= MOST_QUEUED) {
      this.dropped++
      return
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
    const sent = all.slice(0, most)
    const cut = all.length - sent.length + this.dropped
    this.queue = []
    this.dropped = 0
    const now = this.now()
    for (const [key, h] of this.hushed) {
      if (h.count < 1) continue
      const [place = ''] = key.split(' ')
      if (sent.length < most) sent.push({ kind: 'repeat', at: h.line.at, place, text: h.line.text, line: h.line, count: h.count, isSoft: true })
      h.count = 0
    }
    if (cut > 0) sent.push({ kind: 'note', at: now, place: '', text: `${cut} more lines matched and were left out: search_logs finds them. Make the rules narrower.`, line: null, count: cut, isSoft: true })
    this.taker = null
    take(sent)
  }

  take(taker: (events: WakeEvent[]) => void): () => void {
    this.taker = taker
    this.offer()
    return () => {
      if (this.taker === taker) this.taker = null
    }
  }

  get isWaited(): boolean {
    return this.taker !== null
  }

  step(): void {
    const now = this.now()
    for (const [every, at] of this.digestAt) {
      if (now < at) continue
      this.digestAt.set(every, now + every * MIN)
      for (const [place, o] of this.open) {
        this.add({ kind: 'digest', at: now, place, text: sayTally(o.tally, now), line: null, count: 1, isSoft: false })
        o.tally = freshTally(now)
      }
    }
    for (const r of this.rules) {
      if (r.on !== 'daily') continue
      const [h, m] = r.at.split(':').map(Number)
      const due = new Date(now)
      due.setHours(h ?? 0, m ?? 0, 0, 0)
      if (this.lastStep < due.getTime() && now >= due.getTime()) this.add({ kind: 'daily', at: now, place: '', text: `It is ${r.at}`, line: null, count: 1, isSoft: false })
    }
    this.lastStep = now
  }

  close(): void {
    for (const o of this.open.values()) o.close()
    this.open.clear()
    if (this.gathering) clearTimeout(this.gathering)
    this.gathering = null
    this.taker = null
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
  if (!v.length || v.length > MOST_RULES) throw new RuleError('wakeOn', `Give 1 to ${MOST_RULES} rules`)
  return v.map((raw, i): WakeRule => {
    const at = `wakeOn[${i}]`
    const r = (typeof raw === 'object' && raw !== null ? raw : {}) as Record<string, unknown>
    if (r.on === 'pods') return { on: 'pods' }
    if (r.on === 'daily') {
      if (typeof r.at !== 'string' || !/^([01]\d|2[0-3]):[0-5]\d$/.test(r.at)) throw new RuleError(`${at}.at`, 'at is a local time such as 02:05')
      return { on: 'daily', at: r.at }
    }
    if (r.on === 'digest') {
      const every = r.everyMins ?? 15
      if (typeof every !== 'number' || !Number.isInteger(every) || every < 5 || every > 1440) throw new RuleError(`${at}.everyMins`, 'everyMins is 5 to 1440')
      const fields = r.fields ?? []
      if (!Array.isArray(fields) || fields.length > MOST_FIELDS || fields.some(f => typeof f !== 'string' || !f || f.length > 80)) throw new RuleError(`${at}.fields`, `fields names up to ${MOST_FIELDS} number fields, such as duration_ms`)
      return { on: 'digest', everyMins: every, ...(fields.length ? { fields: fields as string[] } : {}) }
    }
    if (r.on !== 'lines') throw new RuleError(`${at}.on`, `on is one of ${RULE_KINDS.join(', ')}`)
    const level = LEVELS.find(l => l === r.level)
    if (r.level !== undefined && r.level !== null && !level) throw new RuleError(`${at}.level`, `level is one of ${LEVELS.join(', ')}`)
    const query = typeof r.query === 'string' ? r.query.trim() : ''
    if (query.length > 300) throw new RuleError(`${at}.query`, 'query is at most 300 characters')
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
