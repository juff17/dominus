import { dirname, join } from 'node:path'

import { isRecord } from '../../core/json.ts'
import type { Logger } from '../../core/log.ts'
import { settingsFile } from '../../settings/settings.ts'
import { Until } from '../../settings/catalog.ts'
import { readStateFile, updateStateFile } from '../../core/state-file.ts'

export type Watch = { pipeline: boolean; comments: boolean; rebase: boolean; ping: boolean }
export type WatchKey = keyof Watch
export const WATCH_KEYS: readonly WatchKey[] = ['pipeline', 'comments', 'rebase', 'ping']
export const DEFAULT_WATCH: Watch = { pipeline: true, comments: true, rebase: true, ping: false }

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

export type AttachRecord = AttachOptions & { at: number }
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
