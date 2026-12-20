import { copyFileSync, existsSync, mkdirSync, readdirSync, renameSync, rmdirSync, statSync, unlinkSync, utimesSync } from 'node:fs'
import { dirname, join, resolve } from 'node:path'
import { writeAtomic } from '../core/json.ts'
import { errCode, logger, warnOnce } from '../core/log.ts'

const log = logger('watch')

export function reviews(dir: string, ids: Iterable<string>): Map<string, number> {
  const map = new Map<string, number>()
  for (const id of ids) {
    try {
      map.set(id, statSync(join(dir, id)).mtimeMs)
    } catch (err) {
      if (errCode(err) !== 'ENOENT') warnOnce(log, 'review mark unreadable', err, { path: join(dir, id) })
    }
  }
  return map
}

export const REVIEW_KEEP_MS = 24 * 60 * 60 * 1000

export const pruneReviews = (dir: string, live: ReadonlySet<string>, now = Date.now(), keep = REVIEW_KEEP_MS): number => pruneMarks(dir, id => live.has(id), now, keep)

export const pruneStopped = (dir: string, live: ReadonlySet<string>, now = Date.now(), keep = REVIEW_KEEP_MS): number =>
  pruneMarks(dir, name => live.has(name.split('.')[0] ?? ''), now, keep)

export const STOP_REQUEST_KEEP_MS = 60 * 60 * 1000
export const pruneStopRequests = (dir: string, now = Date.now(), keep = STOP_REQUEST_KEEP_MS): number => pruneMarks(dir, () => false, now, keep)

export function pruneMarks(dir: string, kept: (name: string) => boolean, now = Date.now(), keep = REVIEW_KEEP_MS): number {
  let names: string[] = []
  try {
    names = readdirSync(dir)
  } catch (err) {
    if (errCode(err) !== 'ENOENT') warnOnce(log, 'marks folder unreadable', err, { path: dir })
    return 0
  }
  let removed = 0
  for (const id of names) {
    if (kept(id)) continue
    const path = join(dir, id)
    try {
      if (now - statSync(path).mtimeMs < keep) continue
      unlinkSync(path)
      removed++
    } catch (err) {
      if (errCode(err) !== 'ENOENT') warnOnce(log, 'mark not removed', err, { path })
    }
  }
  return removed
}

export type GoneMarks = (dir: string, sessionOf: (name: string) => string, live: ReadonlySet<string>, now: number) => number

export const MARK_STALE_MS = 14 * 24 * 3600_000

export function goneMarks(keep = REVIEW_KEEP_MS, stale = MARK_STALE_MS): GoneMarks {
  const since = new Map<string, number>()
  return (dir, sessionOf, live, now) => {
    let names: string[] = []
    try {
      names = readdirSync(dir)
    } catch (err) {
      if (errCode(err) !== 'ENOENT') warnOnce(log, 'marks folder unreadable', err, { path: dir })
      return 0
    }
    const listed = new Set<string>()
    let removed = 0
    for (const name of names) {
      const key = `${dir}\0${name}`
      listed.add(key)
      if (live.has(sessionOf(name))) {
        since.delete(key)
        continue
      }
      const from = since.get(key) ?? now
      since.set(key, from)
      const path = join(dir, name)
      try {
        if (now - from < keep && now - statSync(path).mtimeMs < stale) continue
        unlinkSync(path)
        removed++
      } catch (err) {
        if (errCode(err) !== 'ENOENT') warnOnce(log, 'mark not removed', err, { path })
      }
      since.delete(key)
    }
    for (const key of since.keys()) if (key.startsWith(`${dir}\0`) && !listed.has(key)) since.delete(key)
    return removed
  }
}

export function moveOld(from: string, to: string): number {
  if (resolve(from) === resolve(to)) return 0
  let st: ReturnType<typeof statSync>
  try {
    st = statSync(from)
  } catch (err) {
    if (errCode(err) !== 'ENOENT') warnOnce(log, 'old marks unreadable', err, { path: from })
    return 0
  }
  if (!st.isDirectory()) return moveFile(from, to) ? 1 : 0
  let moved = 0
  try {
    mkdirSync(to, { recursive: true })
    for (const name of readdirSync(from)) if (moveFile(join(from, name), join(to, name))) moved++
    rmdirSync(from)
  } catch (err) {
    warnOnce(log, 'old marks not moved', err, { from, to })
  }
  return moved
}

function moveFile(from: string, to: string): boolean {
  try {
    if (existsSync(to)) {
      unlinkSync(from)
      return false
    }
    mkdirSync(dirname(to), { recursive: true })
    try {
      renameSync(from, to)
    } catch (err) {
      if (errCode(err) !== 'EXDEV') throw err
      const st = statSync(from)
      copyFileSync(from, to)
      utimesSync(to, st.atime, st.mtime)
      unlinkSync(from)
    }
    return true
  } catch (err) {
    warnOnce(log, 'old mark not moved', err, { from, to })
    return false
  }
}

export function review(dir: string, id: string): void {
  try {
    writeAtomic(join(dir, id), '')
  } catch (err) {
    warnOnce(log, 'review mark not written', err, { path: join(dir, id) })
  }
}

export function stoppedTasks(dir: string): Map<string, Set<string>> {
  const map = new Map<string, Set<string>>()
  try {
    for (const name of readdirSync(dir)) {
      const [session, task] = name.split('.')
      if (!task) continue
      const tasks = map.get(session) ?? new Set()
      map.set(session, tasks.add(task))
    }
  } catch (err) {
    warnOnce(log, 'stopped folder unreadable', err, { path: dir })
  }
  return map
}
