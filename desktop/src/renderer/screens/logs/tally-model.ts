import { LogSpan } from '../../../../../backend/services/workspace/hub/layout.ts'
import { type LogLine, RowKind } from './model.ts'

const MINUTE = 60_000
export const SPAN_MS: Readonly<Record<LogSpan, number>> = { '1m': MINUTE, '5m': 5 * MINUTE, '15m': 15 * MINUTE, '30m': 30 * MINUTE, '1h': 60 * MINUTE, '4h': 240 * MINUTE, '1d': 1440 * MINUTE }
const LONGEST = SPAN_MS[LogSpan.Day1]
const MOST = 50_000

export type Count = { errors: number; warnings: number; isShort: boolean; why: string }
type Mark = { at: number; isError: boolean }

export function wholeFrom(lines: readonly LogLine[]): number {
  const firsts = new Map<string, number>()
  for (const l of lines) if (l.kind !== RowKind.Event) firsts.set(l.place, Math.min(firsts.get(l.place) ?? l.at, l.at))
  return firsts.size ? Math.max(...firsts.values()) : Number.POSITIVE_INFINITY
}

export class Tally {
  private readonly marks = new Map<string, Mark>()
  private readonly most: number
  private from = Number.POSITIVE_INFINITY
  private to = Number.NEGATIVE_INFINITY
  private short: { until: number; why: string } | null = null

  constructor(most = MOST) {
    this.most = most
  }

  add(lines: readonly LogLine[]): void {
    for (const l of lines) {
      if (l.kind === RowKind.Event) continue
      this.to = Math.max(this.to, l.at)
      if (l.head === null && (l.level === 'error' || l.level === 'warn')) this.marks.set(l.ref, { at: l.at, isError: l.level === 'error' })
    }
    this.trim()
  }

  begin(lines: readonly LogLine[]): void {
    const from = wholeFrom(lines)
    this.from = from <= this.to ? Math.min(this.from, from) : from
    this.add(lines)
  }

  gap(): void {
    this.from = Number.POSITIVE_INFINITY
  }

  read(from: number, to: number, lines: readonly LogLine[], why: string | null): void {
    this.add(lines)
    this.from = Math.min(this.from, from)
    this.to = Math.max(this.to, to)
    if (why !== null) this.short = { until: to, why }
  }

  needs(start: number): boolean {
    return start < this.from
  }

  count(start: number): Count {
    let errors = 0
    let warnings = 0
    for (const m of this.marks.values()) {
      if (m.at < start) continue
      if (m.isError) errors++
      else warnings++
    }
    const isShort = this.short !== null && start < this.short.until
    return { errors, warnings, isShort, why: isShort ? (this.short?.why ?? '') : '' }
  }

  private trim(): void {
    const old = this.to - LONGEST - MINUTE
    for (const [ref, m] of this.marks) if (m.at < old) this.marks.delete(ref)
    if (this.marks.size <= this.most) return
    const all = [...this.marks].sort((a, b) => a[1].at - b[1].at)
    const cut = all.slice(0, all.length - this.most)
    for (const [ref] of cut) this.marks.delete(ref)
    this.short = { until: Math.max(this.short?.until ?? 0, cut.at(-1)?.[1].at ?? 0), why: `Only the newest ${this.most.toLocaleString('en-US')} are counted` }
  }
}
