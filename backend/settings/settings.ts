// One flat JSON file of key → value, holding only the ones changed from their
// default, so the watcher (Python) and the tray widget (QML, through tray.ts)
// can read it too. A value that's missing, of the wrong type or out of range
// reads as its default, so a hand-edited file can't break anything that
// reads it.

import { statSync } from 'node:fs'
import { homedir } from 'node:os'
import { basename } from 'node:path'

import { isRecord, readJson, writeAtomic } from '../core/json.ts'
import { file } from '../core/contract.ts'
import { withLockSync } from '../core/lock.ts'
import { errCode, errorMessage, logger, warnOnce } from '../core/log.ts'
import { expandHome } from '../core/paths.ts'
import type { ListRow, Setting, SettingValue } from './rows.ts'
import { BY_KEY, ROWS, type RowOf, type SettingKey, type SettingRow, type Settings, row } from './catalog.ts'

const log = logger('settings')

// AGENT_HUB_SETTINGS points everything at another file. It's read on each
// call, so a test can set it after importing a module that reads settings.
export const settingsFile = (): string => file('settings')

// A host as gh and glab take it: a name, and a port when it has one.
export const HOST_PATTERN = /^[a-z0-9]([a-z0-9-]*[a-z0-9])?(\.[a-z0-9]([a-z0-9-]*[a-z0-9])?)*(:\d{1,5})?$/
export const MAX_HOSTS = 8

export function valid<R extends Setting>(r: R, v: unknown): v is R['default'] {
  switch (r.type) {
    case 'choice':
      return r.choices.some(c => c.value === v)
    case 'bool':
      return typeof v === 'boolean'
    case 'number':
      // Whole numbers only: they're sizes tmux takes (split-window -l 32.5%
      // fails) and counts.
      return typeof v === 'number' && Number.isInteger(v) && v >= r.min && v <= r.max
    case 'flags':
      return Array.isArray(v) && v.every((x: unknown) => r.choices.some(c => c.value === x))
    case 'file':
      return v === '' || (isText(v, 500) && /^(\/|~\/)/.test(v))
    case 'hosts':
      return validHosts(v)
    case 'list':
      return validList(r, v)
    case 'text':
      return v === '' || (isText(v, r.max) && r.item.test(v))
  }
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

// A pasted address keeps only its host.
const hostOf = (h: string): string => (/^\w+:\/\//.test(h) ? h.replace(/^\w+:\/\//, '').replace(/\/.*$/, '') : h).toLowerCase()
export function parseHosts(text: string): string[] | null {
  const list = [...new Set(text.split(/[\s,]+/).filter(Boolean).map(hostOf))]
  return validHosts(list) ? list : null
}

const isText = (v: unknown, most: number): v is string => typeof v === 'string' && v.trim() !== '' && v.length <= most && !/[\t\n\r]/.test(v)

const isMissing = (e: unknown): boolean => errCode(e) === 'ENOENT'

// {} when it's missing; throws when it's there but unreadable, broken or not
// an object.
function readObjectStrict(file: string): Record<string, unknown> {
  const r = readJson(file)
  if (!r.found) {
    if (r.missing) return {}
    throw r.err
  }
  if (!isRecord(r.value)) throw new Error(`${basename(file)} holds no JSON object`)
  return r.value
}

// {} for a broken file too, so a hand edit can't break what reads it.
export function readObject(file: string): Record<string, unknown> {
  try {
    return readObjectStrict(file)
  } catch (e) {
    log.warn('file unreadable', { path: file, err: errorMessage(e) })
    return {}
  }
}

// A setting that moved to another key reads the old one's value until the
// new one is saved.
const RENAMED: Record<string, string> = { 'todo.handoff.defaultRepo': 'general.folder' }
const renamed = (saved: Record<string, unknown>): Record<string, unknown> =>
  Object.fromEntries(Object.entries(RENAMED).flatMap(([from, to]) => (from in saved && !(to in saved) ? [[to, saved[from]]] : [])))

// A setting added later whose value, in a file written before it, follows
// from what that file holds: GitLab is on where GitLab hosts were set,
// since every host listed was asked before it could be switched off.
const DERIVED: Record<string, (saved: Record<string, unknown>) => unknown> = {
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
  return valid(r, v) ? v : r.default
}

// Not the mtime alone: two writes in one clock tick share it, and a reader that read between them would keep the first.
// Every write here renames a new inode into place, and an editor writing in
// place changes the size or the ctime.
function versionOf(file: string): string {
  try {
    const s = statSync(file)
    return `${s.ino}:${s.size}:${s.mtimeMs}:${s.ctimeMs}`
  } catch (e) {
    // No file yet: every value is its default. Any other failure reads the
    // same way, but says so, once, since this runs on every read.
    if (!isMissing(e)) warnOnce(log, 'file unreadable', e, { path: file })
    return ''
  }
}

// The hub and dominusd read it often, so it's read again only when the file
// changes.
let cache: { file: string; version: string; values: Settings } | undefined
export function load(file = settingsFile()): Settings {
  const version = versionOf(file)
  if (cache?.file === file && cache.version === version) return cache.values
  const saved = raw(file)
  // Built from ROWS, which has every key, each value checked against its row.
  const values = Object.freeze(Object.fromEntries(ROWS.map(r => [r.key, savedOrDefault(r, saved)]))) as Settings
  cache = { file, version, values }
  return values
}

const same = (a: unknown, b: unknown): boolean => JSON.stringify(a) === JSON.stringify(b)

const writeJson = (file: string, value: unknown): void => writeAtomic(file, `${JSON.stringify(value, null, 2)}\n`)

// A lock held longer than this belongs to a writer that died.
const STALE_LOCK_MS = 5000

// A value back at its default is left out, so a default changed here later
// reaches everyone who never changed it. Keys this version doesn't know are
// kept. A file that's there but won't read as an object throws: it reads as
// every default, so writing it back with one value would lose all the others
// for good. More than one process can write it, so each change holds a
// lock from its read to its write: two at once would otherwise both read
// the old file and the second lose the first.
export const set = <K extends SettingKey>(key: K, value: RowOf<K>['default'], file = settingsFile()): Settings => setMany({ [key]: value }, file)

// Several keys in one write, under one lock: every one is checked first, and
// the file has all of them or none.
export function setMany(values: Partial<Record<SettingKey, SettingValue>>, file = settingsFile()): Settings {
  const rows = Object.entries(values).map(([key, value]) => {
    const r = BY_KEY.get(key)
    if (!r || !valid(r, value)) throw new Error(`Not a value for ${key}: ${JSON.stringify(value)}`)
    return [r, key as SettingKey, value as SettingValue] as const
  })
  withLockSync(`${file}.lock`, { staleMs: STALE_LOCK_MS, log }, () => change(rows, file))
  // The new file can take the old one's freed inode, at the same size in the
  // same tick, which versionOf can't tell apart.
  cache = undefined
  return load(file)
}

function change(rows: readonly (readonly [SettingRow, SettingKey, SettingValue])[], file: string): void {
  let saved: Record<string, unknown>
  try {
    const strict = readObjectStrict(file)
    const base = { ...renamed(strict), ...strict }
    // Written out, so what it reads as now no longer hangs on the other keys.
    saved = { ...derived(base), ...base }
    for (const from of Object.keys(RENAMED)) delete saved[from]
  } catch (e) {
    throw new Error(`${basename(file)} is broken, fix it by hand first: ${errorMessage(e)}`, { cause: e })
  }
  for (const [r, key, value] of rows) {
    if (same(value, r.default)) delete saved[key]
    else saved[key] = value
  }
  // A default left out would read back as the derived value instead.
  for (const [, key, value] of rows) {
    const d = derived(saved)
    if (key in d && !same(d[key], value)) saved[key] = value
  }
  writeJson(file, saved)
}

// General's Default folder as set: '' when it isn't.
export const chosenFolderSetting = (v: Settings = load()): string => {
  const folder = v['general.folder']
  return typeof folder === 'string' ? folder.trim() : ''
}

// Where an agent starts when nothing names a folder: General's Default
// folder, else home.
export const defaultFolderSetting = (v: Settings = load()): string => chosenFolderSetting(v) || '~'

// Home when that folder isn't on disk, so a start never fails over it.
export function defaultFolder(v: Settings = load(), isDir = (d: string): boolean => !!statSync(d, { throwIfNoEntry: false })?.isDirectory()): string {
  const folder = expandHome(defaultFolderSetting(v))
  return isDir(folder) ? folder : homedir()
}

export const reset = (key: SettingKey, file = settingsFile()): Settings => set(key, row(key).default, file)

// Every setting back to its default at once, Settings › General's Reset to
// defaults. A key that isn't a setting here (one a newer version wrote)
// stays; a broken file is the one case where nothing of it is kept, since
// all of it is being reset anyway.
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
