import { Level, logger } from '../../../core/log.ts'
import { isBenign, isContinuation, isError, isExceptionLine, normalize } from '../../../core/logline.ts'
import { Hit } from '../../../agents/watching/lines.ts'
import { cut, length } from '../../../agents/watching/reply.ts'
import { type Write, settings } from '../../../agents/watching/shared.ts'

export const LOG = logger('watch_logs')
export const COMMAND = 'dominus-watch-logs'

export const FLOOD_WINDOW = 10
const MAX_SEEN = 5000
export const DOCKER_RETRY = 3
export const RECONNECT_FIRST = 5
export const RECONNECT_MOST = 120
export const TIMING = { podPoll: 20, streamOk: 60, runTimeout: 30 }
export const REPLAY_KEEP = 2 * TIMING.podPoll

export type Limits = { trace: number; line: number; flood: number }
export function readLimits(): Limits {
  const s = settings()
  return { trace: Math.trunc(s['logger.traceLines']), line: Math.trunc(s['logger.lineChars']), flood: s['logger.floodLimit'] }
}

export type Out = (line: string) => void

export function lineOut(write: Write, limits: Pick<Limits, 'line'>): Out {
  return line => {
    const shown = limits.line > 0 && length(line) > limits.line ? cut(line, limits.line) : line
    write(shown)
    if (LOG.enabled(Level.Debug)) LOG.debug('event', { text: shown })
  }
}

const mono = (): number => performance.now() / 1000

export type Clock = { mono: () => number; now: () => number }
export const CLOCK: Clock = { mono, now: Date.now }

export function parseSince(value: string | null | undefined, now: () => number = Date.now): number {
  if (!value) return now()
  const m = /^(\d+)([smh])$/.exec(value)
  if (m) return now() - Number(m[1]) * { s: 1, m: 60, h: 3600 }[m[2] as 's' | 'm' | 'h'] * 1000
  const at = Date.parse(value)
  if (Number.isNaN(at)) throw new Error(`--since takes a duration such as 5m or an ISO time, not ${JSON.stringify(value)}`)
  return at
}

export const stamp = (ms: number): string => new Date(ms).toISOString().replace(/\.\d+Z$/, 'Z')
export const stampMs = (ms: number): string => new Date(ms).toISOString()

const userPattern = (p: string): RegExp =>
  new RegExp(
    p
      .replace(/\(\?P</g, '(?<')
      .replace(/\(\?P=(\w+)\)/g, '\\k<$1>')
      .replace(/\\A/g, '^')
      .replace(/\\Z/g, '$'),
    'i',
  )

export type FilterArgs = { match: string[]; ignore: string[]; only_match: boolean; dedup: number }
type Seen = { tag: string; text: string; first: number; count: number }

export class Filter {
  readonly match: RegExp[]
  readonly ignore: RegExp[]
  readonly onlyMatch: boolean
  readonly dedup: number
  readonly seen = new Map<string, Seen>()
  windowStart: number
  windowCount = 0
  floodDropped = 0
  readonly continuing = new Map<string, [number, boolean]>()
  readonly out: Out
  readonly limits: Limits
  readonly clock: () => number
  readonly maxSeen: number

  constructor(args: FilterArgs, out: Out, limits: Limits, clock: () => number = mono, maxSeen = MAX_SEEN) {
    this.match = args.match.map(userPattern)
    this.ignore = args.ignore.map(userPattern)
    this.onlyMatch = args.only_match
    this.dedup = args.dedup
    this.out = out
    this.limits = limits
    this.clock = clock
    this.maxSeen = maxSeen
    this.windowStart = clock()
  }

  classify(text: string): Hit | null {
    if (this.match.some(p => p.test(text))) return Hit.Match
    if (!this.onlyMatch && isError(text) && !isBenign(text)) return Hit.Error
    return null
  }

  feed(source: string, raw: string): void {
    const text = raw.trimEnd()
    if (!text || this.ignore.some(p => p.test(text))) return
    const tag = this.classify(text)
    const [left, keep] = this.continuing.get(source) ?? [0, false]
    const exceptionLine = isExceptionLine(text)
    if (left && tag !== Hit.Match && (isContinuation(text) || exceptionLine)) {
      const ends = exceptionLine && left < this.limits.trace
      this.continuing.set(source, ends ? [0, false] : [left - 1, keep])
      if (keep) this.send(`    ${text.trim()}`)
      return
    }
    if (tag === null) {
      this.continuing.set(source, [0, false])
      return
    }
    const norm = normalize(text)
    const key = `${tag}\0${norm}`
    const entry = this.seen.get(key)
    const t = this.clock()
    if (entry && t - entry.first < this.dedup) {
      entry.count++
      this.seen.delete(key)
      this.seen.set(key, entry)
      this.continuing.set(source, [this.limits.trace, false])
      return
    }
    if (entry?.count) {
      if (this.send(`[repeat] x${entry.count + 1} in last ${this.dedup}s: ${text}`)) this.remember(key, tag, norm, t)
      this.continuing.set(source, [this.limits.trace, false])
      return
    }
    this.continuing.set(source, tag === Hit.Error ? [this.limits.trace, true] : [0, false])
    if (this.send(`[${tag}] ${source}: ${text}`)) this.remember(key, tag, norm, t)
  }

  remember(key: string, tag: string, text: string, t: number): void {
    this.seen.delete(key)
    this.seen.set(key, { tag, text, first: t, count: 0 })
    while (this.seen.size > this.maxSeen) {
      const oldest = this.seen.keys().next().value
      if (oldest === undefined) break
      this.seen.delete(oldest)
    }
  }

  private window(t: number): void {
    if (t - this.windowStart > FLOOD_WINDOW) {
      if (this.floodDropped) this.out(`[watch] flood: dropped ${this.floodDropped} lines in ${FLOOD_WINDOW}s`)
      this.windowStart = t
      this.windowCount = 0
      this.floodDropped = 0
    }
  }

  private send(line: string): boolean {
    this.window(this.clock())
    this.windowCount++
    if (this.windowCount > this.limits.flood) {
      this.floodDropped++
      return false
    }
    this.out(line)
    return true
  }

  notice(line: string): void {
    this.send(line)
  }

  flushRepeats(): void {
    const t = this.clock()
    this.window(t)
    for (const [key, entry] of [...this.seen]) {
      if (t - entry.first < this.dedup) continue
      if (entry.count) {
        this.send(`[repeat] x${entry.count} in last ${this.dedup}s: ${entry.text}`)
        entry.first = t
        entry.count = 0
      } else this.seen.delete(key)
    }
  }
}
