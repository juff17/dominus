import { readJsonFile, writeAtomic } from './json.ts'
import { type LockOptions, withLockSync } from './lock.ts'
import type { Logger } from './log.ts'

export type StateFile<T> = {
  file: string
  parse: (v: unknown) => T
  log?: Pick<Logger, 'warn'>
  unreadable?: string
}

export function readStateFile<T>({ file, parse, log, unreadable }: StateFile<T>): T {
  return parse(readJsonFile(file, log, unreadable))
}

export function writeStateFile(file: string, value: unknown, pretty = false): void {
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
