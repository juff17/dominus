import { readdirSync } from 'node:fs'

import { errorMessage, logger, warnOnce } from '../core/log.ts'
import { type ApprovalResult, type Proposal, ProposalStatus, readProposalFile, readProposals, runningNow, takeOut, withProposalLock } from './proposals.ts'
import { steadyClock } from '../core/steady.ts'
import { t } from '../core/text.ts'

const log = logger('watch')

export const ORPHAN_GRACE_MS = 60_000
export const UNLISTED_KEEP_MS = 3 * 24 * 3600_000
const SWEEP_MS = 10_000
const CLOSED_SESSION_KIND = 'worktree'

export type Dismiss = (p: Proposal) => Promise<ApprovalResult>
const removeFile =
  (dir: string): Dismiss =>
  async p => {
    if (!/^[A-Za-z0-9_-]+$/.test(p.id)) throw new Error('not an approval id')
    return withProposalLock(dir, p.id, () => {
      const now = (readProposalFile(p.id, dir) ?? p) as Proposal & { running?: unknown }
      if (runningNow(now.running)) return { ok: false, message: t('tray.act.beingApproved') }
      takeOut(dir, `${p.id}.json`)
      return { ok: true, message: t('tray.act.dismissed') }
    })
  }

function listable(dir: string): boolean {
  try {
    readdirSync(dir)
    return true
  } catch (err) {
    warnOnce(log, 'sessions folder unreadable, so no orphans are swept', err, { path: dir })
    return false
  }
}

export type OrphanOptions = {
  dir: string
  sessionsDir: string
  dismiss?: Dismiss
}

export type Orphans = {
  sweep(live: ReadonlySet<string>, at: number, jobsListed?: boolean): Promise<void>
}

export function orphanSweeper({ dir, sessionsDir, dismiss = removeFile(dir) }: OrphanOptions): Orphans {
  const goneSince = new Map<string, number>()
  let sweptAt = Number.NEGATIVE_INFINITY
  let firstAt = Number.POSITIVE_INFINITY
  let busy = false
  let wallAt = 0
  const passed = steadyClock(() => wallAt)

  const drop = async (p: Proposal): Promise<boolean> => (await dismiss(p)).ok

  async function sweep(live: ReadonlySet<string>, at: number, jobsListed = true): Promise<void> {
    wallAt = at
    const now = passed()
    if (busy || now - sweptAt < SWEEP_MS || !listable(sessionsDir)) return
    sweptAt = now
    firstAt = Math.min(firstAt, at)
    busy = true
    try {
      await dropOrphans(live, at, now, jobsListed)
    } finally {
      busy = false
    }
  }

  async function dropOrphans(live: ReadonlySet<string>, at: number, now: number, jobsListed: boolean): Promise<void> {
    const old = (p: Proposal): boolean => p.at !== undefined && at - Math.max(p.at, firstAt) >= UNLISTED_KEEP_MS
    const outlives = (p: Proposal): boolean => p.kind === CLOSED_SESSION_KIND || p.status === ProposalStatus.Scheduled || (p.status === ProposalStatus.Failed && p.scheduled_by !== undefined)
    const orphans = readProposals(dir).filter(p => p.claude_session && !live.has(p.claude_session) && !outlives(p) && (jobsListed || old(p)))
    const ids = new Set(orphans.map(p => p.id))
    for (const id of goneSince.keys()) if (!ids.has(id)) goneSince.delete(id)
    for (const p of orphans) {
      const since = goneSince.get(p.id) ?? now
      goneSince.set(p.id, since)
      if (now - since < ORPHAN_GRACE_MS) continue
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
