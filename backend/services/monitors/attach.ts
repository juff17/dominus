import { dirname, join } from 'node:path'

import { isRecord } from '../../core/json.ts'
import { type Logger, errorMessage } from '../../core/log.ts'
import { settingsFile } from '../../settings/settings.ts'
import { Until } from '../../settings/catalog.ts'
import { readStateFile, updateStateFile } from '../../core/state-file.ts'
import { isJustNow } from '../../core/steady.ts'
import { sameUrl } from '../../core/pr-label.ts'
import type { RunRow } from './rows.ts'

export type Watch = { pipeline: boolean; comments: boolean; rebase: boolean; ping: boolean }
export type WatchKey = keyof Watch
export const WATCH_KEYS: readonly WatchKey[] = ['pipeline', 'comments', 'rebase', 'ping']

export const UNTILS: readonly Until[] = Object.values(Until)

export type AttachOptions = { watch: Watch; until: Until; model: string; effort: string; brief: string }

export const watchOf = (on: readonly string[]): Watch => ({
  pipeline: on.includes('pipeline'),
  comments: on.includes('comments'),
  rebase: on.includes('rebase'),
  ping: on.includes('ping'),
})
export const untilOf = (v: string): Until => UNTILS.find(u => u === v) ?? Until.Merged

export const BRIEF_LABEL = 'Brief:'
const UNTIL_WORDS: Record<Until, string> = {
  merged: 'until merged or closed',
  pipeline: 'until the pipeline passes',
  '8h': 'for 8 hours',
  '24h': 'for 24 hours',
}
const WATCHED: Record<Exclude<WatchKey, 'ping'>, string> = { pipeline: 'pipeline', comments: 'comments', rebase: 'rebase' }

export function attachLine(o: Pick<AttachOptions, 'watch' | 'until'>): string {
  const keys = Object.keys(WATCHED) as (keyof typeof WATCHED)[]
  const on = keys.filter(k => o.watch[k]).map(k => WATCHED[k])
  const off = keys.filter(k => !o.watch[k]).map(k => WATCHED[k])
  const parts = [
    `watch ${on.join(', ') || 'nothing'}`,
    ...(off.length ? [`skip ${off.join(', ')}`] : []),
    ...(o.watch.ping ? ['ping on every comment'] : []),
    UNTIL_WORDS[o.until],
  ]
  return `Attach options: ${parts.join('; ')}.`
}

type AttachRecord = AttachOptions & { at: number }
export type Attached = Record<string, AttachRecord>

export const monitorsDir = (): string => join(dirname(settingsFile()), 'monitors')
export const attachedFile = (): string => join(monitorsDir(), 'attached.json')

const KEEP_MS = 30 * 24 * 3600 * 1000

const isWatch = (v: unknown): v is Watch => isRecord(v) && WATCH_KEYS.every(k => typeof v[k] === 'boolean')
const isRecordOf = (v: unknown): v is AttachRecord =>
  isRecord(v) &&
  isWatch(v.watch) &&
  UNTILS.some(u => u === v.until) &&
  typeof v.model === 'string' &&
  typeof v.effort === 'string' &&
  typeof v.brief === 'string' &&
  typeof v.at === 'number'

const attachedOf = (raw: unknown): Attached =>
  isRecord(raw) ? Object.fromEntries(Object.entries(raw).filter((e): e is [string, AttachRecord] => isRecordOf(e[1]))) : {}

export function readAttached(file = attachedFile(), log?: Pick<Logger, 'warn'>): Attached {
  return readStateFile({ file, parse: attachedOf, log, unreadable: 'attach records unreadable' })
}

export const ARMING_MS = 3 * 60_000

export function isArming(url: string, attached: Attached, rows: readonly RunRow[], now: number): boolean {
  const want = sameUrl(url)
  const at = Math.max(0, ...Object.entries(attached).flatMap(([u, r]) => (sameUrl(u) === want ? [r.at] : [])))
  return isJustNow(at, ARMING_MS, now) && !rows.some(r => !r.standIn && sameUrl(r.url) === want && r.m.startedAt > at - ARMING_MS)
}

export function disarm(d: { attached: Attached }, urls: Iterable<string>, startedAt: number, log: Pick<Logger, 'warn'>, now = Date.now(), file = attachedFile()): void {
  const wanted = new Set([...urls].map(sameUrl))
  if (!Object.keys(d.attached).some(u => wanted.has(sameUrl(u)))) return
  const isIts = (u: string, r: AttachRecord): boolean => wanted.has(sameUrl(u)) && startedAt > r.at - ARMING_MS
  const aged = (r: AttachRecord): AttachRecord => ({ ...r, at: Math.min(r.at, now - ARMING_MS) })
  try {
    d.attached = updateStateFile({ file, parse: attachedOf }, onDisk => Object.fromEntries(Object.entries(onDisk).map(([u, r]) => [u, isIts(u, r) ? aged(r) : r])), true)
  } catch (err) {
    log.warn('attach records not written', { path: file, err: errorMessage(err) })
  }
}

export function recordAttached(urls: readonly string[], o: AttachOptions, now: number, file = attachedFile()): Attached {
  return updateStateFile(
    { file, parse: attachedOf },
    onDisk => {
      const kept = Object.entries(onDisk).filter(([, r]) => now - r.at < KEEP_MS)
      return Object.fromEntries([...kept, ...urls.map(u => [u, { ...o, at: now }] as const)])
    },
    true,
  )
}
