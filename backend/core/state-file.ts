import { renameSync } from 'node:fs'
import { readJson, writeAtomic } from './json.ts'
import { type LockOptions, withLockSync } from './lock.ts'
import { type Logger, errCode, errorMessage, logger } from './log.ts'

const state = logger('state')

export type StateFile<T> = {
  file: string
  parse: (v: unknown) => T
  log?: Pick<Logger, 'warn'>
  unreadable?: string
}

export function readStateFile<T>({ file, parse, log, unreadable = 'file unreadable' }: StateFile<T>): T {
  const r = readJson(file)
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
  try {
    renameSync(file, to)
  } catch (err) {
    if (errCode(err) === 'ENOENT') return
    throw err
  }
  log.warn('damaged file kept aside', { path: to })
}

function spareUnread(file: string): void {
  if (!unread.has(file)) return
  const r = readJson(file)
  if (r.found) throw new Error(`${file} couldn’t be read before, so it isn’t written over`)
  if (!r.missing && !isDamage(r.err)) throw r.err
  if (!r.missing) keepAside(file)
  unread.delete(file)
}

export function writeStateFile(file: string, value: unknown, pretty = false): void {
  spareUnread(file)
  writeAtomic(file, `${JSON.stringify(value, null, pretty ? 2 : undefined)}\n`)
}

const STALE_MS = 2000

export function withFileLock<R>(file: string, fn: () => R, opts: Partial<LockOptions> = {}): R {
  return withLockSync(`${file}.lock`, { staleMs: STALE_MS, ...opts }, fn)
}

export function updateStateFile<T>(f: StateFile<T>, change: (onDisk: T) => T, pretty = false): T {
  return withFileLock(f.file, () => {
    const next = change(readStateFile(f))
    writeStateFile(f.file, next, pretty)
    return next
  })
}
