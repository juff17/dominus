import type { FileReview, Review } from '../../../backend/services/approvals/diffs/api.ts'
import { type InlineRow, LineKind, RowKind, type SplitRow } from './diffrows.ts'

export type { FileReview, Review }
export const FlagKind = { Auth: 'auth', Data: 'data', Contract: 'contract', Concurrency: 'concurrency', Errors: 'errors', Rule: 'rule', Unsure: 'unsure', Conflict: 'conflict', Check: 'check', Other: 'other' } as const
export type FlagKind = (typeof FlagKind)[keyof typeof FlagKind]
export type ShownFlag = FileReview['flags'][number]

export const KIND_NAME: Record<FlagKind, string> = {
  auth: 'Auth',
  data: 'Data loss',
  contract: 'API',
  concurrency: 'Concurrency',
  errors: 'Errors',
  rule: 'Business rule',
  unsure: 'Unsure',
  conflict: 'Conflict',
  check: 'Weaker check',
  other: 'Review',
}

type Row = SplitRow | InlineRow

function newLineOf(r: Row): number | null {
  if (r.kind === RowKind.Line) return r.line.n
  if (r.kind === RowKind.Pair) return r.right && r.right.kind !== LineKind.Del ? r.right.num : null
  return null
}

const isCode = (r: Row): boolean => r.kind === RowKind.Line || r.kind === RowKind.Pair

function positions(rows: readonly Row[]): (number | null)[] {
  let prev = 0
  return rows.map(r => {
    if (r.kind === RowKind.Gap) {
      prev = r.key + r.count - 1
      return null
    }
    if (!isCode(r)) return null
    const n = newLineOf(r)
    if (n !== null) {
      prev = n
      return n
    }
    return prev + 1
  })
}

const within = (pos: number | null, start: number, end: number): boolean => pos !== null && pos >= start && pos <= end

export type Marked = { cls: Map<number, string>; notes: Map<number, ShownFlag[]> }

export function markRows(rows: readonly Row[], review: FileReview | undefined): Marked {
  const cls = new Map<number, string>()
  const notes = new Map<number, ShownFlag[]>()
  if (!review?.flags.length) return { cls, notes }
  const pos = positions(rows)
  const addNote = (i: number, f: ShownFlag) => notes.set(i, [...(notes.get(i) ?? []), f])
  for (const f of review.flags) {
    if (f.start === null || f.end === null) {
      addNote(0, f)
      continue
    }
    let first = -1
    rows.forEach((_, i) => {
      if (!within(pos[i], f.start as number, f.end as number)) return
      if (!cls.has(i)) cls.set(i, f.isStale ? 'cd-flagged cd-stale' : f.isReviewed ? 'cd-flagged cd-seen' : 'cd-flagged')
      if (first < 0) first = i
    })
    if (first < 0) {
      const gap = rows.findIndex(r => r.kind === RowKind.Gap && (f.start as number) >= r.key && (f.start as number) < r.key + r.count)
      first = Math.max(gap, 0)
    }
    addNote(first, f)
  }
  return { cls, notes }
}

export type FlagStop = { path: string; flag: ShownFlag }

export function flagStops(files: readonly { path: string; review?: FileReview }[]): FlagStop[] {
  return files.flatMap(f => (f.review?.flags ?? []).filter(x => !x.isStale).map(flag => ({ path: f.path, flag })))
}

export type FlagSpot = { id: string; before: readonly string[] }

export const flagIndex = (ids: readonly string[], spot: FlagSpot | null): number => (spot ? ids.indexOf(spot.id) : -1)

export function nextFlag(ids: readonly string[], spot: FlagSpot | null, dir: 1 | -1): number {
  const at = flagIndex(ids, spot)
  const passed = spot ? ids.filter(id => spot.before.includes(id)).length : 0
  const to = at >= 0 ? at + dir : dir === 1 ? passed : passed - 1
  return (to + ids.length) % ids.length
}

export type FlagMarks = Readonly<Record<string, boolean>>

export function withMarks<F extends { review?: FileReview }>(files: readonly F[], marks: FlagMarks): readonly F[] {
  if (!Object.keys(marks).length) return files
  return files.map(f => {
    if (!f.review?.flags.some(x => !x.isStale && x.id in marks)) return f
    return { ...f, review: { ...f.review, flags: f.review.flags.map(x => (x.isStale ? x : { ...x, isReviewed: marks[x.id] ?? x.isReviewed })) } }
  })
}

export function pendingMarks(files: readonly { review?: FileReview }[], marks: FlagMarks): FlagMarks {
  const kept = new Map(files.flatMap(f => (f.review?.flags ?? []).map(x => [x.id, x.isReviewed] as const)))
  const left = Object.entries(marks).filter(([id, on]) => kept.get(id) !== on)
  return left.length === Object.keys(marks).length ? marks : Object.fromEntries(left)
}

export type ReviewState = { kind: 'off' } | { kind: 'unchecked' } | { kind: 'changed'; files: number; stops: number } | { kind: 'flagged'; stops: number } | { kind: 'clean' }

export function reviewState(review: Review, files: readonly { review?: FileReview }[]): ReviewState {
  if (!review) return { kind: 'off' }
  if (review.checkedAt === null) return { kind: 'unchecked' }
  const changed = files.filter(f => f.review && !f.review.isChecked).length
  const stops = flagStops(files as { path: string; review?: FileReview }[]).length
  if (changed) return { kind: 'changed', files: changed, stops }
  return stops ? { kind: 'flagged', stops } : { kind: 'clean' }
}

export function scrollToFlag(root: () => HTMLElement | null, id: string, tries = 30): void {
  const el = root()?.querySelector(`[data-flag="${CSS.escape(id)}"]`)
  if (el) {
    el.scrollIntoView({ block: 'center' })
    return
  }
  if (tries > 0) setTimeout(() => scrollToFlag(root, id, tries - 1), 100)
}
