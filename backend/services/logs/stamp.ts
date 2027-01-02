import { createHash } from 'node:crypto'

const STAMPED = /^(\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d)(?:\.(\d{1,9}))?(Z|[+-]\d\d:\d\d) ?/

export type Stamp = { ms: number; nanos: number; order: bigint }

export function splitStamp(line: string): { stamp: string; text: string } | null {
  const m = STAMPED.exec(line)
  return m ? { stamp: m[0].trimEnd(), text: line.slice(m[0].length) } : null
}

export function readStamp(stamp: string): Stamp | null {
  const m = STAMPED.exec(stamp)
  if (!m) return null
  const whole = Date.parse(`${m[1]}${m[3]}`)
  if (Number.isNaN(whole)) return null
  const nanos = Number((m[2] ?? '').padEnd(9, '0'))
  return { ms: whole + Math.floor(nanos / 1e6), nanos, order: BigInt(whole) * 1_000_000n + BigInt(nanos) }
}

export const WINDOW_MS = 120_000
const MOST_KEPT = 60_000
const LONG_KEY = 60
const LOOSE_NS = 1_000_000_000n

export class Cursor {
  private readonly seen = new Map<string, number>()
  private queue: { ms: number; key: string }[] = []
  private from = 0
  private newest = 0n
  private replayTo: bigint | null = null
  private replayed = new Map<string, number>()
  private isAhead = false

  rewind(now: number): void {
    this.replayTo = this.newest
    this.isAhead = Number(this.newest / 1_000_000n) > now + WINDOW_MS
    this.replayed = new Map()
  }

  take(s: Stamp, text: string): number | null {
    const key = `${s.order} ${text.length > LONG_KEY ? createHash('sha1').update(text).digest('base64') : text}`
    if (this.replayTo !== null) {
      if (!this.isAhead && s.ms < Number(this.newest / 1_000_000n) - WINDOW_MS) return null
      if (s.order > this.replayTo + LOOSE_NS) this.replayTo = null
      else {
        const n = (this.replayed.get(key) ?? 0) + 1
        this.replayed.set(key, n)
        if (n <= (this.seen.get(key) ?? 0)) return null
      }
    }
    const before = this.seen.get(key) ?? 0
    this.seen.set(key, before + 1)
    this.queue.push({ ms: s.ms, key })
    if (s.order > this.newest) this.newest = s.order
    this.trim()
    return before
  }

  private trim(): void {
    const oldest = Number(this.newest / 1_000_000n) - WINDOW_MS
    while (this.from < this.queue.length) {
      const first = this.queue[this.from]
      if (!first || (first.ms >= oldest && this.queue.length - this.from <= MOST_KEPT)) break
      this.from++
      const n = (this.seen.get(first.key) ?? 1) - 1
      if (n > 0) this.seen.set(first.key, n)
      else this.seen.delete(first.key)
    }
    if (this.from > 10_000) {
      this.queue = this.queue.slice(this.from)
      this.from = 0
    }
  }
}
