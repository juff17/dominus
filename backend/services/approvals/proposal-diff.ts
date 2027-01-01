import { type Proposal, ProposalStatus } from '../../agents/proposals.ts'
import { t } from '../../core/text.ts'
import { changeOf, gitAsync } from './diffs/diff.ts'
import { errorMessage, logger } from '../../core/log.ts'
import { runExec } from './engine.ts'
import { openFrom } from './open.ts'
import { type Known, sessionOf } from '../../agents/owner.ts'
import { headReader, worktreeLines } from './diffs/flags.ts'
import { reviewFiles } from './diffs/changes.ts'
import { sigOf } from './diffs/viewed.ts'
import type { Context } from '../../server/context.ts'
import { Problem } from '../../server/http.ts'
import { isFlagsOn, withReview } from './diffs/flag-review.ts'

const log = logger('dominusd')

export const isLive = (p: Proposal): boolean => p.kind === 'open' && (p.status === ProposalStatus.Pending || p.status === ProposalStatus.Failed)
export const git = { exec: runExec }

export async function pushDiff(p: Proposal, from: string, to: string, path = '', full = false) {
  const cwd = String(p.worktree ?? '')
  if (!cwd || !from || !to) throw new Problem(422, 'no-diff', t('desktop.api.noDiff'))
  try {
    return await changeOf(gitAsync, cwd, from, to, path, full)
  } catch (err) {
    throw new Problem(422, 'git-failed', errorMessage(err))
  }
}

export const markerOf = (p: Proposal, ctx: Pick<Context, 'agents'>): Known => sessionOf(p, ctx.agents()) ?? { id: p.claude_session ?? '' }

const reading = new Map<string, Promise<string>>()

function baseNow(p: Proposal): Promise<string> {
  const key = `${p.id}\0${p.head ?? ''}`
  const was = reading.get(key)
  if (was) return was
  const now = openFrom(git, p).finally(() => reading.delete(key))
  reading.set(key, now)
  return now
}

export async function wholeDiff(p: Proposal, path = '', full = false) {
  let from = (p.kind === 'open' ? p.from : p.lease) ?? ''
  if (isLive(p))
    from = await baseNow(p).catch((err: unknown) => {
      log.warn('base not read again, so the diff is against the one it was proposed on', { id: p.id, err: errorMessage(err) })
      return from
    })
  return pushDiff(p, from, p.head ?? '', path, full)
}

export async function pushReview<F extends { path: string }>(p: Proposal, of: Known, files: F[], same: ReadonlyMap<string, string>) {
  if (!isFlagsOn() || !of.id) return { review: null, files }
  const worktree = String(p.worktree ?? '')
  let root = ''
  let own: Set<string> | null = null
  try {
    const r = await reviewFiles(gitAsync, worktree)
    root = r.root
    if (p.kind === 'push') own = new Set(r.paths)
  } catch (err) {
    log.warn('review flags unread', { id: p.id, err: errorMessage(err) })
    return { review: null, files }
  }
  const head = headReader(gitAsync, root, p.head ?? '')
  const here = worktreeLines(root)
  return withReview(
    of,
    files,
    path => (same.has(path) ? sigOf(root, path) : head.sig(path)),
    path => (same.has(path) ? here(path) : head.lines(path)),
    f => own !== null && !own.has(f.path),
  )
}
