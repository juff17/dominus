import type { Review, ReviewChecker, ToReview } from '../../../agents/classify.ts'
import { Level, logger, warnOnce } from '../../../core/log.ts'
import { ChangesError, ChangesErrorType, reviewFiles } from './changes.ts'
import { type Git, gitAsync } from './diff.ts'
import { sigOf, viewedAt, viewedOf } from './viewed.ts'

const log = logger('watch')

const REVIEW_EVERY_MS = 60_000
const RETRY_MS = 10_000

type Entry = { review: Review | null; nextAt: number; marksAt: number; since: number }

export function reviewChecker({ dir, git = gitAsync, every = REVIEW_EVERY_MS, now = Date.now }: { dir: string; git?: Git; every?: number; now?: () => number }): ReviewChecker {
  const known = new Map<string, Entry>()
  let running: Promise<void> | null = null

  async function current(cwd: string): Promise<Map<string, string>> {
    try {
      const { root, paths } = await reviewFiles(git, cwd)
      const sigs = new Map<string, string>()
      for (const p of paths) sigs.set(p, await sigOf(root, p))
      return sigs
    } catch (err) {
      if (err instanceof ChangesError && err.type === ChangesErrorType.NotARepo) return new Map()
      throw err
    }
  }

  async function pass(due: readonly ToReview[]): Promise<void> {
    const byCwd = new Map<string, Promise<Map<string, string>>>()
    for (const a of due) {
      const marksAt = viewedAt(dir, a.id)
      let review: Review | null = known.get(a.id)?.review ?? null
      let wait = every
      try {
        let files = byCwd.get(a.cwd)
        if (!files) byCwd.set(a.cwd, (files = current(a.cwd)))
        const sigs = await files
        const marks = viewedOf(dir, a.id)
        let left = 0
        for (const [path, sig] of sigs) if (marks[path] !== sig) left++
        review = { left, at: marksAt }
      } catch (err) {
        warnOnce(log, 'review check failed', err, { id: a.id, cwd: a.cwd })
        wait = RETRY_MS
      }
      known.set(a.id, { review, nextAt: now() + wait, marksAt, since: a.since })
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
        return !e || e.since !== a.since || at >= e.nextAt || viewedAt(dir, a.id) !== e.marksAt
      })
      if (!due.length) return
      const started = now()
      running = pass(due)
        .then(() => {
          if (log.enabled(Level.Debug)) log.debug('review checked', { n: due.length, ms: now() - started })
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
