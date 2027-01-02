import type { Review, ReviewChecker, ToReview } from '../../../agents/classify.ts'
import { Level, logger, warnOnce } from '../../../core/log.ts'
import { ChangesError, ChangesErrorType, type ReviewFiles, reviewFiles } from './changes.ts'
import { type Git, gitAsync } from './diff.ts'
import { gitStamps } from './git-stamps.ts'
import { sigOf, viewedAt, viewedOf } from './viewed.ts'

const log = logger('watch')

const REVIEW_EVERY_MS = 60_000
const LIST_AGAIN_MS = 5 * 60_000
const RETRY_MS = 10_000

type Entry = { review: Review | null; checkedAt: number; wait: number; marksAt: number; since: number }
type Listed = Pick<ReviewFiles, 'root' | 'paths'> & { stamps: string; at: number }

export function reviewChecker({ dir, git = gitAsync, every = REVIEW_EVERY_MS, now = Date.now }: { dir: string; git?: Git; every?: number; now?: () => number }): ReviewChecker {
  const known = new Map<string, Entry>()
  const lists = new Map<string, Listed>()
  let running: Promise<void> | null = null

  async function filesIn(cwd: string): Promise<Pick<ReviewFiles, 'root' | 'paths'>> {
    try {
      return await reviewFiles(git, cwd)
    } catch (err) {
      if (err instanceof ChangesError && err.type === ChangesErrorType.NotARepo) return { root: cwd, paths: [] }
      throw err
    }
  }

  async function listOf(cwd: string, mayHaveChanged: boolean, isMoving: boolean): Promise<Listed> {
    const stamps = gitStamps(cwd)
    const had = lists.get(cwd)
    if (had && !mayHaveChanged && had.stamps === stamps && Math.abs(now() - had.at) < LIST_AGAIN_MS) return had
    lists.delete(cwd)
    const at = now()
    const { root, paths } = await filesIn(cwd)
    const list = { root, paths, stamps, at }
    if (!isMoving) lists.set(cwd, list)
    return list
  }

  async function current(cwd: string, agents: readonly ToReview[]): Promise<Map<string, string>> {
    const isMoving = agents.some(a => a.isMoving)
    const { root, paths } = await listOf(cwd, isMoving || agents.some(a => known.get(a.id)?.since !== a.since), isMoving)
    const sigs = new Map<string, string>()
    for (const p of paths) sigs.set(p, await sigOf(root, p))
    return sigs
  }

  async function pass(due: readonly ToReview[]): Promise<void> {
    const byCwd = new Map<string, Promise<Map<string, string>>>()
    for (const a of due) {
      const marksAt = viewedAt(dir, a)
      let review: Review | null = known.get(a.id)?.review ?? null
      let wait = every
      try {
        let files = byCwd.get(a.cwd)
        if (!files) byCwd.set(a.cwd, (files = current(a.cwd, due.filter(x => x.cwd === a.cwd))))
        const sigs = await files
        const marks = viewedOf(dir, a)
        let left = 0
        for (const [path, sig] of sigs) if (marks[path] !== sig) left++
        review = { left, at: marksAt }
      } catch (err) {
        warnOnce(log, 'review check failed', err, { id: a.id, cwd: a.cwd })
        lists.delete(a.cwd)
        wait = RETRY_MS
      }
      known.set(a.id, { review, checkedAt: now(), wait, marksAt, since: a.since })
    }
  }

  return {
    get: id => known.get(id)?.review ?? null,
    refresh(agents, at) {
      const listed = new Set(agents.map(a => a.id))
      for (const id of known.keys()) if (!listed.has(id)) known.delete(id)
      const folders = new Set(agents.filter(a => !a.isMoving).map(a => a.cwd))
      for (const cwd of lists.keys()) if (!folders.has(cwd)) lists.delete(cwd)
      if (running) return
      const due = agents.filter(a => {
        const e = known.get(a.id)
        return !e || e.since !== a.since || Math.abs(at - e.checkedAt) >= e.wait || viewedAt(dir, a) !== e.marksAt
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
