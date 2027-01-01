import { mkdirSync, renameSync, rmdirSync, statSync, unlinkSync, utimesSync } from 'node:fs'
import { dirname } from 'node:path'

import { type Logger, errCode, logger } from './log.ts'

export type Release = () => void
export type LockOptions = {
  staleMs: number
  timeoutMs?: number
  waitMs?: number
  log?: Pick<Logger, 'warn'>
}

export class LockHeld extends Error {
  readonly path: string
  constructor(path: string) {
    super(`${path} is held`)
    this.name = 'LockHeld'
    this.path = path
  }
}

const sharedLog = logger('lock')
let breaks = 0

type Folder = { ino: number; birthtimeMs: number }
type Seen = Folder & { mtimeMs: number }

const isSame = (a: Folder, b: Folder): boolean => a.ino === b.ino && a.birthtimeMs === b.birthtimeMs

export function breakStale(path: string, staleMs: number, log: Pick<Logger, 'warn'>, seen?: Seen, moved?: () => void): void {
  let found: Seen
  try {
    found = seen ?? statSync(path)
  } catch (err) {
    if (errCode(err) !== 'ENOENT') log.warn('lock unreadable', { path, err })
    return
  }
  if (Date.now() - found.mtimeMs <= staleMs) return
  const aside = `${path}.stale.${process.pid}.${++breaks}`
  try {
    renameSync(path, aside)
  } catch (err) {
    if (errCode(err) !== 'ENOENT') log.warn('stale lock not removed', { path, err })
    return
  }
  moved?.()
  try {
    const moved = statSync(aside)
    if (isSame(moved, found)) {
      if (moved.isDirectory()) rmdirSync(aside)
      else unlinkSync(aside)
      log.warn('stale lock removed', { path, ms: Math.round(Date.now() - found.mtimeMs) })
      return
    }
  } catch (err) {
    log.warn('stale lock not removed', { path, err })
    return
  }
  giveBack(path, aside, log)
}

function giveBack(path: string, aside: string, log: Pick<Logger, 'warn'>): void {
  try {
    mkdirSync(path)
  } catch (err) {
    log.warn('lock lost', { path, err: errCode(err) === 'EEXIST' ? 'taken by another while aside' : err })
    try {
      rmdirSync(aside)
    } catch (rmErr) {
      log.warn('stale lock not removed', { path: aside, err: rmErr })
    }
    return
  }
  try {
    renameSync(aside, path)
  } catch (err) {
    log.warn('lock not given back', { path, err })
  }
}

function take(path: string, staleMs: number, log: Pick<Logger, 'warn'>): Folder | undefined {
  try {
    mkdirSync(path)
    return statSync(path)
  } catch (err) {
    if (errCode(err) !== 'EEXIST') throw err
  }
  breakStale(path, staleMs, log)
  return undefined
}

function releaser(path: string, taken: Folder, log: Pick<Logger, 'warn'>): Release {
  let released = false
  return () => {
    if (released) return
    released = true
    try {
      if (!isSame(statSync(path), taken)) {
        log.warn('lock lost', { path, err: 'held by another at release' })
        return
      }
      rmdirSync(path)
    } catch (err) {
      log.warn('lock not released', { path, err })
    }
  }
}

const waitOut = (staleMs: number): number => staleMs + 1000

const pause = (ms: number): void => void Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms)

export function lockSync(path: string, { staleMs, timeoutMs = waitOut(staleMs), waitMs = 20, log = sharedLog }: LockOptions): Release {
  mkdirSync(dirname(path), { recursive: true })
  const until = performance.now() + timeoutMs
  for (;;) {
    const taken = take(path, staleMs, log)
    if (taken) return releaser(path, taken, log)
    if (performance.now() >= until) throw new LockHeld(path)
    pause(waitMs)
  }
}

const sleep = (ms: number) => new Promise<void>(resolve => setTimeout(resolve, ms))

export async function lock(path: string, { staleMs, timeoutMs = waitOut(staleMs), waitMs = 50, log = sharedLog }: LockOptions): Promise<Release> {
  mkdirSync(dirname(path), { recursive: true })
  const until = performance.now() + timeoutMs
  for (;;) {
    const taken = take(path, staleMs, log)
    if (taken) return releaser(path, taken, log)
    if (performance.now() >= until) throw new LockHeld(path)
    await sleep(waitMs)
  }
}

export function withLockSync<T>(path: string, opts: LockOptions, fn: () => T): T {
  const release = lockSync(path, opts)
  try {
    return fn()
  } finally {
    release()
  }
}

export async function withLock<T>(path: string, opts: LockOptions, fn: (keep: () => void) => Promise<T>): Promise<T> {
  const release = await lock(path, opts)
  const keep = (): void => {
    try {
      utimesSync(path, new Date(), new Date())
    } catch (err) {
      ;(opts.log ?? sharedLog).warn('lock not kept fresh', { path, err })
    }
  }
  try {
    return await fn(keep)
  } finally {
    release()
  }
}
