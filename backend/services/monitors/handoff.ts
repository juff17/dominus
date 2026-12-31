import { join } from 'node:path'

import { isRecord, num, records, str } from '../../core/json.ts'
import type { Logger } from '../../core/log.ts'
import { readStateFile, updateStateFile } from '../../core/state-file.ts'
import type { SavedHandoff } from '../../server/module.ts'
import { monitorsDir } from './attach.ts'
import { sameUrl } from '../../core/pr-label.ts'

type Handoffs = Record<string, SavedHandoff[]>

const KEEP_MS = 90 * 24 * 3600 * 1000
const MOST_LATER = 20

export const handoffsFile = (): string => join(monitorsDir(), 'handoffs.json')

const handoffsIn = (v: unknown): SavedHandoff[] =>
  records(v).flatMap(h => {
    const text = str(h.text)
    const at = num(h.at)
    return text && at ? [{ at, session: str(h.session), isOpening: h.isOpening === true, text }] : []
  })

const parse = (v: unknown): Handoffs => (isRecord(v) ? Object.fromEntries(Object.entries(v).map(([url, list]) => [url, handoffsIn(list)])) : {})

const UNREADABLE = 'handoffs unreadable'

export const readHandoffs = (url: string, file = handoffsFile(), log?: Pick<Logger, 'warn'>): SavedHandoff[] =>
  readStateFile({ file, parse, log, unreadable: UNREADABLE })[sameUrl(url)] ?? []

const latest = (list: readonly SavedHandoff[]): number => Math.max(0, ...list.map(h => h.at))

const trimmed = (list: readonly SavedHandoff[]): SavedHandoff[] => {
  const later = list.filter(h => !h.isOpening)
  return [...list.filter(h => h.isOpening), ...later.slice(-MOST_LATER)]
}

export function recordHandoff(url: string, handoff: SavedHandoff, now: number, file = handoffsFile(), log?: Pick<Logger, 'warn'>): void {
  const key = sameUrl(url)
  updateStateFile({ file, parse, log, unreadable: UNREADABLE }, onDisk => {
    const kept = Object.entries(onDisk).filter(([u, list]) => u !== key && now - latest(list) < KEEP_MS)
    return Object.fromEntries([...kept, [key, trimmed([...(onDisk[key] ?? []), handoff])]])
  })
}
