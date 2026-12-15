import { statSync } from 'node:fs'
import { homedir } from 'node:os'
import { basename } from 'node:path'

import { isRecord, readJson, writeAtomic } from '../core/json.ts'
import { file } from '../core/contract.ts'
import { withLockSync } from '../core/lock.ts'
import { errCode, errorMessage, logger, warnOnce } from '../core/log.ts'
import { expandHome } from '../core/paths.ts'
import { SKILL_ID } from '../core/skills.ts'
import type { ListRow, Rule, RulesRow, Setting, SettingValue } from './rows.ts'
import { BY_KEY, ROWS, type RowOf, type SettingKey, type SettingRow, type Settings, row } from './catalog.ts'

const log = logger('settings')

export const settingsFile = (): string => file('settings')

export const HOST_PATTERN = /^[a-z0-9]([a-z0-9-]*[a-z0-9])?(\.[a-z0-9]([a-z0-9-]*[a-z0-9])?)*(:\d{1,5})?$/
export const MAX_HOSTS = 8

export function valid<R extends Setting>(r: R, v: unknown): v is R['default'] {
  switch (r.type) {
    case 'choice':
      return r.choices.some(c => c.value === v)
    case 'bool':
      return typeof v === 'boolean'
    case 'number':
      return typeof v === 'number' && Number.isInteger(v) && ((r.none === true && v === 0) || (v >= r.min && v <= r.max))
    case 'flags':
      return Array.isArray(v) && v.every((x: unknown) => r.choices.some(c => c.value === x))
    case 'order':
      return Array.isArray(v) && v.length === r.choices.length && r.choices.every(c => v.includes(c.value))
    case 'file':
      return v === '' || (isText(v, 500) && /^(\/|~\/)/.test(v))
    case 'hosts':
      return validHosts(v)
    case 'list':
      return validList(r, v)
    case 'text':
      return v === '' || (isText(v, r.max) && r.item.test(v))
    case 'rules':
      return Array.isArray(v) && v.length <= r.max && v.every(x => validRule(r, x))
    case 'skill':
      return typeof v === 'string' && v.length <= 200 && SKILL_ID.test(v)
  }
}

export function validRule(r: RulesRow, v: unknown): v is Rule {
  if (!isRecord(v) || !isRecord(v.match) || !r.actions.some(a => a.value === v.action)) return false
  const authors = v.match.authors
  if (!Array.isArray(authors) || !authors.length || authors.length > r.maxAuthors) return false
  if (!authors.every((a: unknown) => typeof a === 'string' && a.length <= 260 && r.author.test(a))) return false
  return new Set(authors.map((a: string) => a.toLowerCase())).size === authors.length
}

function knownRules(r: RulesRow, saved: unknown[]): Rule[] {
  const kept = saved.filter(x => validRule(r, x)).slice(0, r.max)
  if (kept.length < saved.length) warnOnce(log, 'rules skipped', 'not a rule this version knows', { id: r.key, saved: saved.length, kept: kept.length })
  return kept
}

function validList(r: ListRow, v: unknown): v is string[] {
  if (!Array.isArray(v) || v.length > r.max) return false
  return v.every((w: unknown) => typeof w === 'string' && w.length <= 200 && r.item.test(w)) && new Set(v).size === v.length && r.keep.every(k => v.includes(k))
}

export function parseList(r: ListRow, text: string): string[] | null {
  const typed = text.split(',').map(w => w.trim().replace(/\s+/g, ' ')).filter(Boolean)
  const words = [...new Set([...r.keep.filter(k => !typed.includes(k)), ...typed])]
  return validList(r, words) ? words : null
}

function validHosts(v: unknown): v is string[] {
  if (!Array.isArray(v) || v.length > MAX_HOSTS) return false
  return v.every((h: unknown) => typeof h === 'string' && h.length <= 253 && HOST_PATTERN.test(h)) && new Set(v).size === v.length
}

const hostOf = (h: string): string => (/^\w+:\/\//.test(h) ? h.replace(/^\w+:\/\//, '').replace(/\/.*$/, '') : h).toLowerCase()
export function parseHosts(text: string): string[] | null {
  const list = [...new Set(text.split(/[\s,]+/).filter(Boolean).map(hostOf))]
  return validHosts(list) ? list : null
}

const isText = (v: unknown, most: number): v is string => typeof v === 'string' && v.trim() !== '' && v.length <= most && !/[\t\n\r]/.test(v)

const isMissing = (e: unknown): boolean => errCode(e) === 'ENOENT'

function readObjectStrict(file: string): Record<string, unknown> {
  const r = readJson(file)
  if (!r.found) {
    if (r.missing) return {}
    throw r.err
  }
  if (!isRecord(r.value)) throw new Error(`${basename(file)} holds no JSON object`)
  return r.value
}

export function readObject(file: string): Record<string, unknown> {
  try {
    return readObjectStrict(file)
  } catch (e) {
    log.warn('file unreadable', { path: file, err: errorMessage(e) })
    return {}
  }
}

const RENAMED: Record<string, string> = { 'todo.handoff.defaultRepo': 'general.folder', 'general.codeColours': 'general.codeColors', 'tickets.handoff.sandbox': 'tickets.sandbox' }
const renamed = (saved: Record<string, unknown>): Record<string, unknown> =>
  Object.fromEntries(Object.entries(RENAMED).flatMap(([from, to]) => (from in saved && !(to in saved) ? [[to, saved[from]]] : [])))

const KEPT_MINS: Record<string, number> = { '6h': 360, '24h': 1440, '3d': 4320, '7d': 10080, always: 0 }
const DERIVED: Record<string, (saved: Record<string, unknown>) => unknown> = {
  'monitors.pipelines.keepMins': s => KEPT_MINS[String(s['monitors.pipelines.keepFinished'])],
  'approvals.pipelineRetry': s => (s['monitors.pipelines.autoRetry'] === false ? 'ask' : undefined),
  'tray.noteMins': s => (typeof s['tray.noteHours'] === 'number' ? Math.min(s['tray.noteHours'] * 60, 10080) : undefined),
  'monitors.gitlab': s => (Array.isArray(s['monitors.gitlabHosts']) && s['monitors.gitlabHosts'].length ? true : undefined),
}
const derived = (saved: Record<string, unknown>): Record<string, unknown> =>
  Object.fromEntries(Object.entries(DERIVED).flatMap(([key, of]) => (key in saved || of(saved) === undefined ? [] : [[key, of(saved)]])))

const raw = (file: string): Record<string, unknown> => {
  const read = readObject(file)
  const saved = { ...renamed(read), ...read }
  return { ...derived(saved), ...saved }
}

function savedOrDefault(r: SettingRow, saved: Record<string, unknown>): SettingValue {
  const v = saved[r.key]
  if (r.type === 'rules' && Array.isArray(v)) return knownRules(r, v)
  return valid(r, v) ? v : r.default
}

function versionOf(file: string): string {
  try {
    const s = statSync(file)
    return `${s.ino}:${s.size}:${s.mtimeMs}:${s.ctimeMs}`
  } catch (e) {
    if (!isMissing(e)) warnOnce(log, 'file unreadable', e, { path: file })
    return ''
  }
}

let cache: { file: string; version: string; values: Settings } | undefined
export function load(file = settingsFile()): Settings {
  const version = versionOf(file)
  if (cache?.file === file && cache.version === version) return cache.values
  const saved = raw(file)
  const values = Object.freeze(Object.fromEntries(ROWS.map(r => [r.key, savedOrDefault(r, saved)]))) as Settings
  cache = { file, version, values }
  return values
}

const same = (a: unknown, b: unknown): boolean => JSON.stringify(a) === JSON.stringify(b)

const writeJson = (file: string, value: unknown): void => writeAtomic(file, `${JSON.stringify(value, null, 2)}\n`)

const STALE_LOCK_MS = 5000

export const set = <K extends SettingKey>(key: K, value: RowOf<K>['default'], file = settingsFile()): Settings => setMany({ [key]: value }, file)

export function setMany(values: Partial<Record<SettingKey, SettingValue>>, file = settingsFile()): Settings {
  const rows = Object.entries(values).map(([key, value]) => {
    const r = BY_KEY.get(key)
    if (!r || !valid(r, value)) throw new Error(`Not a value for ${key}: ${JSON.stringify(value)}`)
    return [r, key as SettingKey, value as SettingValue] as const
  })
  withLockSync(`${file}.lock`, { staleMs: STALE_LOCK_MS, log }, () => change(rows, file))
  cache = undefined
  return load(file)
}

function change(rows: readonly (readonly [SettingRow, SettingKey, SettingValue])[], file: string): void {
  let saved: Record<string, unknown>
  try {
    const strict = readObjectStrict(file)
    const base = { ...renamed(strict), ...strict }
    saved = { ...derived(base), ...base }
    for (const from of Object.keys(RENAMED)) delete saved[from]
  } catch (e) {
    throw new Error(`${basename(file)} is broken, fix it by hand first: ${errorMessage(e)}`, { cause: e })
  }
  for (const [r, key, value] of rows) {
    if (same(value, r.default)) delete saved[key]
    else saved[key] = value
  }
  for (const [, key, value] of rows) {
    const d = derived(saved)
    if (key in d && !same(d[key], value)) saved[key] = value
  }
  writeJson(file, saved)
}

export const chosenFolderSetting = (v: Settings = load()): string => {
  const folder = v['general.folder']
  return typeof folder === 'string' ? folder.trim() : ''
}

export const defaultFolderSetting = (v: Settings = load()): string => chosenFolderSetting(v) || '~'

export function defaultFolder(v: Settings = load(), isDir = (d: string): boolean => !!statSync(d, { throwIfNoEntry: false })?.isDirectory()): string {
  const folder = expandHome(defaultFolderSetting(v))
  return isDir(folder) ? folder : homedir()
}

export const reset = (key: SettingKey, file = settingsFile()): Settings => set(key, row(key).default, file)

export function resetAll(file = settingsFile()): Settings {
  withLockSync(`${file}.lock`, { staleMs: STALE_LOCK_MS, log }, () => {
    let saved: Record<string, unknown> = {}
    try {
      saved = readObjectStrict(file)
    } catch (e) {
      log.warn('broken settings replaced', { path: file, err: errorMessage(e) })
    }
    const kept = Object.fromEntries(Object.entries(saved).filter(([k]) => !BY_KEY.has(k) && !(k in RENAMED)))
    writeJson(file, kept)
  })
  cache = undefined
  return load(file)
}
