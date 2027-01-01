import { createHash } from 'node:crypto'
import { Level, type LogLine, LogLineKind, isContinuation, isError, isExceptionLine, levelOf, parseFields } from '../../core/logline.ts'
import { type Place, SourceId, textOf } from '../../core/log-place.ts'
import { followDocker } from './follow-docker.ts'
import { followKube } from './follow-kube.ts'
import { Cursor, readStamp } from './stamp.ts'
import type { Origin, Sink, Status } from './types.ts'
import type { LogWorld } from './world.ts'

const KEPT = 5000
const SLACK = 500
const LONGEST = 8192
const FIRST_LINES = 2000
const MOST_FOLDED = 200
const MOST_CURSORS = 300
const REF_CHARS = 8
const ESCAPES = /\x1b\[[0-9;?]*[ -/]*[@-~]|\x1b\][^\x07\x1b]*(?:\x07|\x1b\\)/g
const CONTROLS = /[\x00-\x08\x0b-\x1f\x7f-\x9f]/g

const cleanText = (raw: string): string => {
  const s = raw.replace(ESCAPES, '').replace(CONTROLS, '').trimEnd()
  return s.length > LONGEST ? `${s.slice(0, LONGEST)}… (${s.length - LONGEST} more characters)` : s
}

const refOf = (place: string, stamp: string, text: string, n: number): string => {
  const hash = createHash('sha1').update(`${place}\n${stamp}\n${text}\n${n}`).digest()
  return `L${(hash.readBigUInt64BE(0) % 36n ** BigInt(REF_CHARS)).toString(36).padStart(REF_CHARS, '0')}`
}

type Raw = { order: bigint; line: LogLine }
type Heading = { ref: string; level: Level; left: number; isTrace: boolean }

export class Lines {
  private readonly heads = new Map<string, Heading>()
  private readonly cursors = new Map<string, Cursor>()

  rewind(now: number, keys?: readonly string[]): void {
    for (const [key, c] of this.cursors) if (!keys || keys.some(k => key === k || key.startsWith(`${k}/`))) c.rewind(now)
  }

  read(from: Origin, stamp: string, raw: string): Raw | null {
    const at = readStamp(stamp)
    if (!at) return null
    const cursor = this.cursors.get(from.key) ?? new Cursor()
    this.cursors.delete(from.key)
    this.cursors.set(from.key, cursor)
    for (const key of this.cursors.keys()) {
      if (this.cursors.size <= MOST_CURSORS) break
      this.cursors.delete(key)
      this.heads.delete(key)
    }
    const n = cursor.take(at, raw)
    if (n === null) return null
    const text = cleanText(raw)
    if (!text.trim()) return null
    const ref = refOf(from.place, at.order.toString(), raw, n)
    const { key: _, ...where } = from
    const head = this.heads.get(from.key)
    const isMore = head && head.left > 0 && (isContinuation(text) || (head.isTrace && isExceptionLine(text)))
    if (isMore) {
      head.left--
      return { order: at.order, line: { ref, at: at.ms, ...where, level: head.level, text, kind: LogLineKind.Line, head: head.ref } }
    }
    const level = levelOf(text, parseFields(text))
    this.heads.set(from.key, { ref, level, left: MOST_FOLDED, isTrace: /^Traceback/.test(text) || isError(text) })
    return { order: at.order, line: { ref, at: at.ms, ...where, level, text, kind: LogLineKind.Line, head: null } }
  }
}

export type StreamEvent = { type: 'lines'; lines: LogLine[] } | { type: 'status'; status: Status } | { type: 'problem'; problem: string | null }
export type Listener = (e: StreamEvent) => void

export class Stream {
  readonly place: string
  lines: LogLine[] = []
  status: Status | null = null
  problem: string | null = null
  isSettled = false
  tail = 0
  private readonly refs = new Map<string, LogLine>()
  private readonly listeners = new Set<Listener>()
  private readonly reader = new Lines()
  private readonly ctl = new AbortController()
  private readonly w: LogWorld
  private pending: Raw[] = []
  private timer: NodeJS.Timeout | null = null
  private readonly openedAt: number
  private events = 0

  private readonly onTrim: (lines: readonly LogLine[]) => void

  constructor(place: Place, w: LogWorld, code: () => string | null, onTrim: (lines: readonly LogLine[]) => void = () => {}) {
    this.onTrim = onTrim
    this.place = textOf(place)
    this.w = w
    this.openedAt = w.now()
    const sink: Sink = {
      line: (from, stamp, text) => this.add(this.reader.read(from, stamp, text)),
      event: (from, text, at, isBad) =>
        this.add({ order: BigInt(at) * 1_000_000n, line: { ref: `E${(++this.events).toString(36)}${refOf(this.place, String(at), text, 0).slice(1, 6)}`, at, ...from, level: isBad ? Level.Warn : Level.Info, text, kind: LogLineKind.Event, head: null } }),
      status: s => {
        const was = this.status
        this.status = s
        if (!was || printOf(was) !== printOf(s)) this.emit({ type: 'status', status: s })
      },
      problem: why => {
        if (why === this.problem) return
        this.problem = why
        if (why) w.log.warn('logs not readable', { path: this.place, err: why })
        this.emit({ type: 'problem', problem: why })
        this.settle()
      },
    }
    const tailOf = (n: number): number => {
      this.tail = Math.min(1000, Math.max(20, Math.ceil(FIRST_LINES / Math.max(1, n))))
      return this.tail
    }
    const started = performance.now()
    w.log.info('log stream opened', { path: this.place })
    const rewind = (keys?: readonly string[]): void => this.reader.rewind(w.now(), keys)
    const run = place.source === SourceId.Docker ? followDocker(place, sink, w, this.ctl.signal, tailOf, rewind) : followKube(place, sink, w, this.ctl.signal, tailOf, rewind, code)
    void run
      .catch((err: unknown) => {
        w.log.error('log stream failed', { path: this.place, err })
        this.isDead = true
        sink.problem('Dominus stopped reading this: open it again')
      })
      .finally(() => w.log.info('log stream closed', { path: this.place, ms: Math.round(performance.now() - started), n: this.lines.length }))
    this.timer = setTimeout(() => this.settle(), w.timing.settleMost)
  }

  private add(raw: Raw | null): void {
    if (!raw || this.ctl.signal.aborted) return
    this.pending.push(raw)
    if (this.isSettled) this.timer ??= setTimeout(() => this.flush(), this.w.timing.flush)
    else this.hold()
  }

  private hold(): void {
    if (this.timer) clearTimeout(this.timer)
    const left = this.w.timing.settleMost - (this.w.now() - this.openedAt)
    this.timer = setTimeout(() => this.settle(), Math.max(0, Math.min(this.w.timing.settle, left)))
  }

  private settle(): void {
    if (this.isSettled) return
    this.isSettled = true
    this.flush()
  }

  flush(): void {
    if (this.timer) clearTimeout(this.timer)
    this.timer = null
    const batch = this.pending
    this.pending = []
    if (!batch.length) return
    batch.sort((a, b) => (a.order < b.order ? -1 : a.order > b.order ? 1 : 0))
    const lines: LogLine[] = []
    for (const { line } of batch) {
      if (this.refs.has(line.ref)) continue
      this.refs.set(line.ref, line)
      lines.push(line)
    }
    if (!lines.length) return
    this.lines = this.lines.concat(lines)
    if (lines.length > KEPT) {
      const cut = this.lines.slice(0, -KEPT)
      for (const l of cut) this.refs.delete(l.ref)
      this.onTrim(cut)
      this.lines = this.lines.slice(-KEPT)
    }
    if (this.lines.length > KEPT + SLACK) {
      const old = this.lines.slice(0, -KEPT)
      for (const l of old) this.refs.delete(l.ref)
      this.onTrim(old)
      this.lines = this.lines.slice(-KEPT)
    }
    this.emit({ type: 'lines', lines })
  }

  isDead = false

  private emit(e: StreamEvent): void {
    for (const l of [...this.listeners]) {
      try {
        l(e)
      } catch (err) {
        this.w.log.error('log listener failed', { path: this.place, err })
      }
    }
  }

  listen(l: Listener): () => void {
    this.listeners.add(l)
    return () => void this.listeners.delete(l)
  }

  get listening(): number {
    return this.listeners.size
  }

  find(ref: string): LogLine | undefined {
    return this.refs.get(ref)
  }

  async settled(): Promise<void> {
    while (!this.isSettled && !this.ctl.signal.aborted) await new Promise(r => setTimeout(r, 25))
  }

  close(): void {
    this.ctl.abort()
    if (this.timer) clearTimeout(this.timer)
    this.timer = null
    this.isSettled = true
  }
}

const printOf = (s: Status): string => JSON.stringify({ ...s, checkedAt: 0, rollout: s.rollout && { ...s.rollout, startedAt: 0 } })
