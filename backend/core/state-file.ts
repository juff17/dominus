import { appendFileSync, existsSync, mkdirSync, readFileSync, readdirSync, renameSync, rmSync, statSync, unlinkSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { type JsonRead, readJson, writeAtomic } from './json.ts'
import { type LockOptions, withLockSync } from './lock.ts'
import { type Logger, errCode, errorMessage, logger, warnOnce } from './log.ts'
import { fileVersion, versionsIn } from './versions.ts'

const state = logger('state')

export type Only = 'open' | { pr: string }
export type Folder = {
  names: (only?: Only) => string[]
  read: (name: string) => JsonRead
  write: (name: string, value: unknown) => void
  remove: (name: string) => boolean
  at: (name: string) => number | undefined
  versions: () => Map<string, string>
  version: () => string
}
export type Whole = { read: () => JsonRead; write: (value: unknown) => void; remove: () => void; version: () => string }
export type Lines = { read: () => unknown[]; add: (value: unknown, most: number) => void }
export type StateStore = {
  whole: (file: string) => Whole | undefined
  folder: (dir: string) => Folder | undefined
  lines: (file: string) => Lines | undefined
  together: <T>(fn: () => T) => T
}

let store: StateStore | null = null
export const keepStateIn = (s: StateStore | null): void => void (store = s)

export type StateFile<T> = {
  file: string
  parse: (v: unknown) => T
  log?: Pick<Logger, 'warn'>
  unreadable?: string
}

export const readState = (file: string): JsonRead => store?.whole(file)?.read() ?? readJson(file)

export function readStateFile<T>({ file, parse, log, unreadable = 'file unreadable' }: StateFile<T>): T {
  const r = readState(file)
  if (r.found || r.missing) {
    unread.delete(file)
    return parse(r.found ? r.value : undefined)
  }
  unread.set(file, r.err)
  log?.warn(unreadable, { path: file, err: errorMessage(r.err) })
  return parse(undefined)
}

const NOT_A_FILE: ReadonlySet<string> = new Set(['EFTYPE', 'EISDIR'])
export const isDamage = (err: unknown): boolean => err instanceof SyntaxError || NOT_A_FILE.has(String(errCode(err) ?? ''))

const unread = new Map<string, unknown>()
export const isUnread = (file: string): boolean => unread.has(file)
export const mayReadLater = (file: string): boolean => unread.has(file) && !isDamage(unread.get(file))

export function keepAside(file: string, log: Pick<Logger, 'warn'> = state): void {
  const to = `${file}.broken-${new Date().toISOString().replace(/[:.]/g, '-')}`
  const saved = store?.whole(file)
  try {
    if (saved) {
      const r = saved.read()
      if (!r.found) return
      writeAtomic(to, textOf(r.value, true))
      saved.remove()
    } else renameSync(file, to)
  } catch (err) {
    if (errCode(err) === 'ENOENT') return
    throw err
  }
  log.warn('unread file kept aside', { path: to })
}

function spareUnread(file: string): void {
  if (!unread.has(file)) return
  const r = readJson(file)
  if (!r.found && !r.missing && !isDamage(r.err)) throw r.err
  if (r.found || !r.missing) keepAside(file)
  unread.delete(file)
}

const PRIVATE = { recursive: true, mode: 0o700 }
const textOf = (value: unknown, pretty: boolean): string => `${JSON.stringify(value, null, pretty ? 2 : undefined)}\n`

export function writeStateFile(file: string, value: unknown, pretty = false): void {
  const saved = store?.whole(file)
  if (saved) return void saved.write(value)
  spareUnread(file)
  writeAtomic(file, textOf(value, pretty))
}

export function removeStateFile(file: string): void {
  const saved = store?.whole(file)
  if (saved) saved.remove()
  else rmSync(file, { force: true })
}

export function hasStateFile(file: string): boolean {
  const saved = store?.whole(file)
  return saved ? saved.read().found : existsSync(file)
}

export const stateVersion = (file: string): string => store?.whole(file)?.version() ?? fileVersion(file)

const STALE_MS = 2000

const isSaved = (file: string): boolean => Boolean(store?.whole(file) ?? store?.folder(dirname(file)))

export function withFileLock<R>(file: string, fn: () => R, opts: Partial<LockOptions> = {}): R {
  if (store && isSaved(file)) return store.together(fn)
  return withLockSync(`${file}.lock`, { staleMs: STALE_MS, ...opts }, fn)
}

export function updateStateFile<T>(f: StateFile<T>, change: (onDisk: T) => T, pretty = false): T {
  return withFileLock(f.file, () => {
    const next = change(readStateFile(f))
    writeStateFile(f.file, next, pretty)
    return next
  })
}

const written = new Map<string, number>()

function plainFolder(dir: string, pretty: boolean): Folder {
  const wrote = (): void => void written.set(dir, (written.get(dir) ?? 0) + 1)
  const at = (name: string): string => join(dir, name)
  return {
    names: () => readdirSync(dir),
    read: name => readJson(at(name)),
    write: (name, value) => {
      mkdirSync(dir, PRIVATE)
      writeAtomic(at(name), value === undefined ? '' : textOf(value, pretty))
      wrote()
    },
    remove: name => {
      try {
        unlinkSync(at(name))
        wrote()
        return true
      } catch (err) {
        if (errCode(err) === 'ENOENT') return false
        throw err
      }
    },
    at: name => statSync(at(name), { throwIfNoEntry: false })?.mtimeMs,
    versions: () => versionsIn(dir),
    version: () => `${written.get(dir) ?? 0}:${fileVersion(dir)}`,
  }
}

export const stateFolder = (dir: string, { pretty = false }: { pretty?: boolean } = {}): Folder => store?.folder(dir) ?? plainFolder(dir, pretty)

export function jsonNames(folder: Folder, onError: (err: unknown) => void, only?: Only): string[] {
  let names: string[] = []
  try {
    names = folder.names(only)
  } catch (err) {
    onError(err)
  }
  return names.filter(f => f.endsWith('.json')).sort()
}

function plainLines(file: string): Lines {
  return {
    read: () => {
      let text = ''
      try {
        text = readFileSync(file, 'utf8')
      } catch (err) {
        if (errCode(err) === 'ENOENT') return []
        throw err
      }
      const lines: unknown[] = []
      for (const line of text.split('\n').filter(Boolean)) {
        try {
          lines.push(JSON.parse(line))
        } catch (err) {
          warnOnce(state, 'line skipped', err, { path: file })
        }
      }
      return lines
    },
    add: (value, most) => {
      mkdirSync(dirname(file), PRIVATE)
      appendFileSync(file, `${JSON.stringify(value)}\n`, { mode: 0o600 })
      if (statSync(file).size > most) writeAtomic(file, readFileSync(file, 'utf8').slice(-most / 2).replace(/^.*\n/, ''))
    },
  }
}

export const stateLines = (file: string): Lines => store?.lines(file) ?? plainLines(file)
