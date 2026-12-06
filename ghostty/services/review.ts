// With Settings' hub.doneUntil on `reviewed`, a finished agent stays in Done
// until every file it changed is marked Viewed in the desktop's Changes tab
// (services/viewed.ts). git is slow beside a tick, so this reads each
// finished agent's files in the background, one agent at a time, and the
// tick classifies with the last answer (classify.ts resting).

import type { Review, ReviewChecker, ToReview } from '../agents/classify.ts'
import { logger, warnOnce } from '../core/log.ts'
import { ChangesError, reviewFiles } from './changes.ts'
import { type Git, gitAsync } from './diff.ts'
import { sigOf, viewedAt, viewedOf } from './viewed.ts'

const log = logger('watch')

// Read again this often while nothing says it changed: a file can change
// under an agent that's finished, by another agent or by you. An agent that
// finished again, or whose marks moved, is read at the next tick.
export const REVIEW_EVERY_MS = 10_000

type Entry = { review: Review | null; checked: number; marksAt: number; since: number }

export function reviewChecker({ dir, git = gitAsync, every = REVIEW_EVERY_MS, now = Date.now }: { dir: string; git?: Git; every?: number; now?: () => number }): ReviewChecker {
  const known = new Map<string, Entry>()
  let running: Promise<void> | null = null

  // The files to review in a folder and what each holds now; none for a
  // folder that isn't a repo.
  async function current(cwd: string): Promise<Map<string, string>> {
    try {
      const { root, paths } = await reviewFiles(git, cwd)
      const sigs = new Map<string, string>()
      for (const p of paths) sigs.set(p, await sigOf(root, p))
      return sigs
    } catch (err) {
      if (err instanceof ChangesError && err.type === 'not-a-repo') return new Map()
      throw err
    }
  }

  async function pass(due: readonly ToReview[]): Promise<void> {
    // Agents in one folder share its read.
    const byCwd = new Map<string, Promise<Map<string, string>>>()
    for (const a of due) {
      // Taken before the marks are read: a mark made during the read moves
      // it, and the next tick reads again.
      const marksAt = viewedAt(dir, a.id)
      let review: Review | null = known.get(a.id)?.review ?? null
      try {
        let files = byCwd.get(a.cwd)
        if (!files) byCwd.set(a.cwd, (files = current(a.cwd)))
        const sigs = await files
        const marks = viewedOf(dir, a.id)
        let left = 0
        for (const [path, sig] of sigs) if (marks[path] !== sig) left++
        review = { left, at: marksAt }
      } catch (err) {
        // The last answer stands until a read works.
        warnOnce(log, 'review check failed', err, { id: a.id, cwd: a.cwd })
      }
      known.set(a.id, { review, checked: now(), marksAt, since: a.since })
    }
  }

  return {
    get: id => known.get(id)?.review ?? null,
    refresh(agents, at) {
      const listed = new Set(agents.map(a => a.id))
      for (const id of known.keys()) if (!listed.has(id)) known.delete(id)
      if (running) return
      const due = agents.filter(a => {
        const e = known.get(a.id)
        return !e || e.since !== a.since || at - e.checked >= every || viewedAt(dir, a.id) !== e.marksAt
      })
      if (!due.length) return
      const started = now()
      running = pass(due)
        .then(() => {
          if (log.enabled('debug')) log.debug('review checked', { n: due.length, ms: now() - started })
        })
        .catch(err => log.error('review check failed', { err }))
        .finally(() => {
          running = null
        })
    },
    settled: async () => {
      await running
    },
  }
}
