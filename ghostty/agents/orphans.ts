// Babysit proposals left behind by a Claude session that has ended. Nothing
// is left to hear how one went (the session's watch_pr.py ended with it), so
// it would wait in Monitors and the tray forever as a "the session that
// proposed these is gone" row. The watch drops it once the session has been
// gone for ORPHAN_GRACE_MS, which a session file caught half written, or a
// quick `claude --resume`, gets through.

import { readdirSync, unlinkSync } from 'node:fs'
import { join } from 'node:path'

import { errorMessage, logger } from '../core/log.ts'
import { type ApprovalResult, type Proposal, readProposals, runningNow } from './proposals.ts'
import { t } from '../core/text.ts'

const log = logger('watch')

export const ORPHAN_GRACE_MS = 60_000
// With the background jobs unlisted (a claude without `agents --json`, or
// one whose list won't parse), a stopped job's session looks as gone as an
// ended one, and it can still be restarted. Its proposals are kept this long
// past their writing before they count as orphans, rather than forever.
export const UNLISTED_KEEP_MS = 3 * 24 * 3600_000
const SWEEP_MS = 10_000

// How an orphan goes. Never through its approval.py: which script a
// proposal names is up to whatever wrote the file, and the watch would run
// it with no one asking. The file is removed instead, unless an approval of
// it is running (its `running` marker, its process alive), which leaves it
// for the next sweep; one killed part way leaves a marker that's let go.
// The id is checked as approval.py's path_of checks it, so one written by
// hand can't name a file outside the folder.
export type Dismiss = (p: Proposal) => Promise<ApprovalResult>
export const removeFile =
  (dir: string): Dismiss =>
  async p => {
    if (runningNow((p as Proposal & { running?: unknown }).running)) return { ok: false, message: t('tray.act.beingApproved') }
    if (!/^[A-Za-z0-9_-]+$/.test(p.id)) throw new Error('not an approval id')
    unlinkSync(join(dir, `${p.id}.json`))
    return { ok: true, message: t('tray.act.dismissed') }
  }

// Whether the folder can be listed: one there but unreadable (EACCES) lists
// no sessions, which would read as every one of them gone.
function listable(dir: string): boolean {
  try {
    readdirSync(dir)
    return true
  } catch {
    // Missing or unreadable: no sweep (sessions.ts logs why).
    return false
  }
}

export type OrphanOptions = {
  // The approvals folder.
  dir: string
  // Claude Code's sessions folder. While it can't be read, every session
  // would look gone, so nothing is dropped.
  sessionsDir: string
  dismiss?: Dismiss
}

export type Orphans = {
  // `live`: the ids of the Claude sessions running now. The watch doesn't
  // wait for it, so a slow approval.py can't hold up a tick; a sweep while
  // one is still going does nothing. `jobsListed` false: the stopped
  // background jobs, which count as live, aren't known (UNLISTED_KEEP_MS).
  sweep(live: ReadonlySet<string>, at: number, jobsListed?: boolean): Promise<void>
}

export function orphanSweeper({ dir, sessionsDir, dismiss = removeFile(dir) }: OrphanOptions): Orphans {
  const goneSince = new Map<string, number>()
  let sweptAt = Number.NEGATIVE_INFINITY
  let busy = false

  const drop = async (p: Proposal): Promise<boolean> => (await dismiss(p)).ok

  async function sweep(live: ReadonlySet<string>, at: number, jobsListed = true): Promise<void> {
    if (busy || at - sweptAt < SWEEP_MS || !listable(sessionsDir)) return
    sweptAt = at
    busy = true
    try {
      await dropOrphans(live, at, jobsListed)
    } finally {
      busy = false
    }
  }

  async function dropOrphans(live: ReadonlySet<string>, at: number, jobsListed: boolean): Promise<void> {
    // A hand-back too: with its session gone nothing would ever take it.
    const old = (p: Proposal): boolean => p.at !== undefined && at - p.at >= UNLISTED_KEEP_MS
    const orphans = readProposals(dir).filter(p => p.claude_session && !live.has(p.claude_session) && (jobsListed || old(p)))
    const ids = new Set(orphans.map(p => p.id))
    for (const id of goneSince.keys()) if (!ids.has(id)) goneSince.delete(id)
    for (const p of orphans) {
      const since = goneSince.get(p.id) ?? at
      goneSince.set(p.id, since)
      if (at - since < ORPHAN_GRACE_MS) continue
      const started = performance.now()
      const fields = { id: p.id, kind: p.kind, status: p.status, session: p.claude_session }
      try {
        const ok = await drop(p)
        const ms = Math.round(performance.now() - started)
        if (ok) {
          goneSince.delete(p.id)
          log.info('orphan proposal dropped', { ...fields, ms })
        } else log.warn('orphan proposal kept', { ...fields, ms })
      } catch (err) {
        log.warn('orphan proposal kept', { ...fields, ms: Math.round(performance.now() - started), err: errorMessage(err) })
      }
    }
  }

  return { sweep }
}
