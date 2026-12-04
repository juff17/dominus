// The marks the watch and the hub leave in the runtime folder: which sessions
// you've looked at (reviewed/) and which monitors you stopped (stopped/).

import { readdirSync, statSync, unlinkSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { errCode, logger, warnOnce } from '../core/log.ts'

const log = logger('watch')

// A file per session in reviewed/, touched by the hub, and by the watch while a
// session's tab is in front. Only the live sessions' are read, since the
// folder keeps every session's since boot until pruneReviews.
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

// Not at once: a session file caught mid-write drops a live session for a
// tick, and a session resumed soon after keeps its mark.
export const REVIEW_KEEP_MS = 24 * 60 * 60 * 1000

export function pruneReviews(dir: string, live: Set<string>, now = Date.now(), keep = REVIEW_KEEP_MS): number {
  let names: string[] = []
  try {
    names = readdirSync(dir)
  } catch (err) {
    warnOnce(log, 'reviewed folder unreadable', err, { path: dir })
    return 0
  }
  let removed = 0
  for (const id of names) {
    if (live.has(id)) continue
    const path = join(dir, id)
    try {
      if (now - statSync(path).mtimeMs < keep) continue
      unlinkSync(path)
      removed++
    } catch (err) {
      warnOnce(log, 'review mark not removed', err, { path })
    }
  }
  return removed
}

export function review(dir: string, id: string): void {
  try {
    writeFileSync(join(dir, id), '')
  } catch (err) {
    warnOnce(log, 'review mark not written', err, { path: join(dir, id) })
  }
}

// Files <session id>.<task id>, written by markStopped (client.ts).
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
