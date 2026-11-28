// A lock between processes: a folder, since mkdir either makes it or finds it
// there in one step. One left by a process that died is taken over once it's
// older than staleMs. Taking a lock waits at most timeoutMs, then throws
// LockHeld, so a holder that hangs can't hang every caller with it.

import { mkdirSync, renameSync, rmdirSync, statSync, unlinkSync } from 'node:fs'
import { dirname } from 'node:path'

import { type Logger, errCode, logger } from './log.ts'

export type Release = () => void
export type LockOptions = {
  // A lock older than this belongs to a holder that died.
  staleMs: number
  // How long to keep trying before LockHeld: a second past staleMs unless
  // given.
  timeoutMs?: number
  // Between tries.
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

type Seen = { ino: number; mtimeMs: number }

// A stale lock is renamed aside before it's removed, and only removed when
// the folder moved is the one found stale: a bare stat then rmdir could
// remove a lock its holder let go of and another process took in between.
// When the folder moved is such a live one, it goes back only into a folder
// this process makes for it first: renamed straight back, it could replace
// one a third process made meanwhile, and two would hold the lock. Tests
// pass `seen` and `moved` to play the other processes.
export function breakStale(path: string, staleMs: number, log: Pick<Logger, 'warn'>, seen?: Seen, moved?: () => void): void {
  let found: Seen
  try {
    found = seen ?? statSync(path)
  } catch (err) {
    // The holder let go meanwhile; the next try takes it.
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
    if (moved.ino === found.ino) {
      // A file is a lock from before locks were folders (the viewers' state
      // files): stale all the same.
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

// Puts back a live lock moved aside by mistake, over a folder of this
// process's own and never over another's.
function giveBack(path: string, aside: string, log: Pick<Logger, 'warn'>): void {
  try {
    mkdirSync(path)
  } catch (err) {
    // A third process took the lock meanwhile. The one moved aside can't go
    // back without replacing it; its holder's release sees the lock isn't
    // the one it made and leaves it be.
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

// One try: the lock's inode when it's now held.
function take(path: string, staleMs: number, log: Pick<Logger, 'warn'>): number | undefined {
  try {
    mkdirSync(path)
    return statSync(path).ino
  } catch (err) {
    if (errCode(err) !== 'EEXIST') throw err
  }
  breakStale(path, staleMs, log)
  return undefined
}

function releaser(path: string, ino: number, log: Pick<Logger, 'warn'>): Release {
  let released = false
  return () => {
    if (released) return
    released = true
    try {
      // Only the folder this holder made: one that's another's since (see
      // giveBack) stays theirs.
      if (statSync(path).ino !== ino) {
        log.warn('lock lost', { path, err: 'held by another at release' })
        return
      }
      rmdirSync(path)
    } catch (err) {
      log.warn('lock not released', { path, err })
    }
  }
}

// By default a taker waits a second past staleMs, so a holder that died is
// waited out and its lock taken over, rather than reported as held.
const waitOut = (staleMs: number): number => staleMs + 1000

const pause = (ms: number): void => void Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms)

// For a short read-modify-write in a program that can block: the tray's
// lists, the settings file.
export function lockSync(path: string, { staleMs, timeoutMs = waitOut(staleMs), waitMs = 20, log = sharedLog }: LockOptions): Release {
  mkdirSync(dirname(path), { recursive: true })
  const until = Date.now() + timeoutMs
  for (;;) {
    const ino = take(path, staleMs, log)
    if (ino !== undefined) return releaser(path, ino, log)
    if (Date.now() >= until) throw new LockHeld(path)
    pause(waitMs)
  }
}

const sleep = (ms: number) => new Promise<void>(resolve => setTimeout(resolve, ms))

export async function lock(path: string, { staleMs, timeoutMs = waitOut(staleMs), waitMs = 50, log = sharedLog }: LockOptions): Promise<Release> {
  mkdirSync(dirname(path), { recursive: true })
  const until = Date.now() + timeoutMs
  for (;;) {
    const ino = take(path, staleMs, log)
    if (ino !== undefined) return releaser(path, ino, log)
    if (Date.now() >= until) throw new LockHeld(path)
    await sleep(waitMs)
  }
}

// fn while holding the lock, released however fn ends.
export function withLockSync<T>(path: string, opts: LockOptions, fn: () => T): T {
  const release = lockSync(path, opts)
  try {
    return fn()
  } finally {
    release()
  }
}
