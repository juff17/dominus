import { join } from 'node:path'
import { dir } from '../../core/contract.ts'
import { isRecord, num, rec, records, str } from '../../core/json.ts'
import { Level, type Logger } from '../../core/log.ts'
import { LEVELS, type LogLine, LogLineKind } from '../../core/logline.ts'
import { isUnread, readStateFile, stateVersion, writeStateFile } from '../../core/state-file.ts'

export const DAY = 24 * 3600_000
export const centerDir = (): string => join(dir('state'), 'log-center')

export type Collection<T extends { id: string }> = {
  all: () => readonly T[]
  get: (id: string) => T | undefined
  put: (item: T) => T
  keep: (want: (item: T) => boolean) => void
  next: () => number
  version: () => number
  isBroken: boolean
}

export function collection<T extends { id: string }>(file: string, parse: (v: Record<string, unknown>) => T | null, log: Pick<Logger, 'warn' | 'error'>): Collection<T> {
  let items: T[] = []
  let n = 0
  let version = 0
  let seen: string | null = null
  const current = (): T[] => {
    const now = stateVersion(file)
    if (now === seen) return items
    const saved = readStateFile({ file, parse: rec, log: { warn: log.error }, unreadable: 'saved logs data unreadable' })
    items = records(saved.items).flatMap(v => {
      const item = parse(v)
      return item ? [item] : []
    })
    n = Math.max(n, num(saved.next))
    seen = now
    version++
    return items
  }
  current()
  const isBroken = isUnread(file)
  const save = (next: T[]) => {
    writeStateFile(file, { next: n, items: next })
    items = next
    seen = stateVersion(file)
    version++
  }
  return {
    all: current,
    get: id => current().find(x => x.id === id),
    put: item => {
      const had = current()
      const at = had.findIndex(x => x.id === item.id)
      save(at < 0 ? [...had, item] : had.map((x, i) => (i === at ? item : x)))
      return item
    },
    keep: want => {
      const had = current()
      const left = had.filter(want)
      if (left.length === had.length) return
      save(left)
    },
    next: () => {
      current()
      return ++n
    },
    version: () => {
      current()
      return version
    },
    isBroken,
  }
}

function lineOf(v: unknown): LogLine | null {
  if (!isRecord(v) || typeof v.ref !== 'string' || typeof v.text !== 'string') return null
  return {
    ref: v.ref,
    at: num(v.at),
    place: str(v.place),
    pod: str(v.pod),
    short: str(v.short),
    container: str(v.container),
    level: LEVELS.find(l => l === v.level) ?? Level.Info,
    text: v.text,
    kind: v.kind === 'event' ? LogLineKind.Event : LogLineKind.Line,
    head: typeof v.head === 'string' ? v.head : null,
  }
}
export const linesOf = (v: unknown): LogLine[] => (Array.isArray(v) ? v : []).flatMap(x => lineOf(x) ?? [])
