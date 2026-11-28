// The JSON files viewers keep between openings (Tickets' cache and links,
// Monitors' cache and attach records): read and checked, and written whole
// through a rename. The links and attach records are changed under a lock;
// the two caches aren't, as the next fetch remakes them, so the last popup
// to write one wins.
//
// Two popups can be open at once (one per window), so a file read at open and
// written back whole later would drop what the other wrote meanwhile.
// updateStateFile reads it again under the lock and hands the change what's
// on disk now.

import { readJsonFile, writeAtomic } from '../../core/json.ts'
import { type LockOptions, withLockSync } from '../../core/lock.ts'
import type { Logger } from '../../core/log.ts'

export type StateFile<T> = {
  file: string
  // What the parsed file holds, or the empty value for undefined (none yet,
  // or unreadable) and anything of the wrong shape.
  parse: (v: unknown) => T
  log?: Pick<Logger, 'warn'>
  // The fixed message an unreadable file is logged with.
  unreadable?: string
}

export function readStateFile<T>({ file, parse, log, unreadable }: StateFile<T>): T {
  return parse(readJsonFile(file, log, unreadable))
}

export function writeStateFile(file: string, value: unknown, pretty = false): void {
  writeAtomic(file, `${JSON.stringify(value, null, pretty ? 2 : undefined)}\n`)
}

// A lock older than this was left by a popup that died holding it: a change
// is a read and a write, never more than milliseconds. The lock waits a
// second past it, so a popup that died is waited out rather than reported,
// and the wait blocks the popup, so it stays short.
const STALE_MS = 2000

// Runs fn holding `${file}.lock`, one holder at a time. Throws LockHeld when
// another keeps it past the wait.
export function withFileLock<R>(file: string, fn: () => R, opts: Partial<LockOptions> = {}): R {
  return withLockSync(`${file}.lock`, { staleMs: STALE_MS, ...opts }, fn)
}

// Reads the file under its lock, writes what `change` makes of it, and
// returns that. Throws when the lock can't be had or the write fails, for
// the caller to log.
export function updateStateFile<T>(f: StateFile<T>, change: (onDisk: T) => T, pretty = false): T {
  return withFileLock(f.file, () => {
    const next = change(readStateFile(f))
    writeStateFile(f.file, next, pretty)
    return next
  })
}
