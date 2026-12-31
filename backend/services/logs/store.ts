import { join } from 'node:path'
import { dir } from '../../core/contract.ts'
import { isRecord, num, rec, records, str } from '../../core/json.ts'
import { Level, type Logger } from '../../core/log.ts'
import { LEVELS, type LogLine, LogLineKind } from '../../core/logline.ts'
import { isUnread, readStateFile, writeStateFile } from '../../core/state-file.ts'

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
  const saved = readStateFile({ file, parse: rec, log: { warn: log.error }, unreadable: 'saved logs data unreadable' })
  const isBroken = isUnread(file)
  let items = records(saved.items).flatMap(v => {
    const item = parse(v)
    return item ? [item] : []
  })
  let n = num(saved.next)
  let version = 0
  const save = (next: T[]) => {
    writeStateFile(file, { next: n, items: next })
    items = next
    version++
  }
  return {
    all: () => items,
    get: id => items.find(x => x.id === id),
    put: item => {
      const at = items.findIndex(x => x.id === item.id)
      save(at < 0 ? [...items, item] : items.map((x, i) => (i === at ? item : x)))
      return item
    },
    keep: want => {
      const left = items.filter(want)
      if (left.length === items.length) return
      save(left)
    },
    next: () => ++n,
    version: () => version,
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
