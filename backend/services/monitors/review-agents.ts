import { existsSync } from 'node:fs'
import { join } from 'node:path'

import { Role, type TicketSpec, slug } from '../../agents/launch.ts'
import { isRecord } from '../../core/json.ts'
import type { Logger } from '../../core/log.ts'
import { MADE_WORKTREE } from '../../core/prompts/shared.ts'
import type { Runner } from '../../core/proc.ts'
import { readStateFile, updateStateFile } from '../../core/state-file.ts'
import { t } from '../../core/text.ts'
import { type Rule, appOf, find } from '../../settings/automations.ts'
import type { Settings } from '../../settings/catalog.ts'
import { monitorsDir } from './attach.ts'
import { remoteKey, repoKey } from './checkout.ts'
import type { HostResult, Pr } from './forge.ts'
import { isDue } from './autostart.ts'

export const reviewAgentsFile = (): string => join(monitorsDir(), 'review-agents.json')

export const RETRY_MS = 10 * 60_000
const KEEP_MS = 90 * 24 * 3600 * 1000

export type Started = Record<string, { at: number; job: string }>

export type ReviewState = { state: 'started' | 'no-clone' | 'failed'; note: string }

const startedOf = (raw: unknown): Started =>
  isRecord(raw)
    ? Object.fromEntries(
        Object.entries(raw).flatMap(([url, r]) => (isRecord(r) && typeof r.at === 'number' ? [[url, { at: r.at, job: typeof r.job === 'string' ? r.job : '' }]] : [])),
      )
    : {}

export const readStarted = (file: string, log?: Pick<Logger, 'warn'>): Started => readStateFile({ file, parse: startedOf, log, unreadable: 'review agent records unreadable' })

export const MOST_STARTS = 5

const wantsReview = (pr: Pr, rules: readonly Rule[], now: number): boolean => (pr.asked && !pr.mine && !!find(rules, appOf(pr.forge), 'asked', 'me')) || isDue(pr, rules, 'review', now)

export function reviewsDue(hosts: readonly HostResult[], rules: readonly Rule[], now: number, started: Started, busy: (url: string) => boolean): Pr[] {
  return hosts.filter(h => h.ok).flatMap(h => h.prs.filter(pr => !started[pr.url] && !busy(pr.url) && wantsReview(pr, rules, now)))
}

export const headRef = (pr: Pick<Pr, 'forge' | 'number'>): string => (pr.forge === 'gh' ? `refs/pull/${pr.number}/head` : `refs/merge-requests/${pr.number}/head`)

export const reviewWorktree = (clone: string, pr: Pick<Pr, 'forge' | 'number' | 'head'>): string =>
  join(clone, '.claude', 'worktrees', `review-${pr.forge === 'gh' ? 'pr' : 'mr'}-${pr.number}-${slug(pr.head)}`.slice(0, 60))

export const refOf = (pr: Pick<Pr, 'forge' | 'repo' | 'number'>): string => `${pr.repo} ${pr.forge === 'gh' ? '#' : '!'}${pr.number}`

export function reviewSpec(pr: Pr, clone: string, worktree: string, sha: string, v: Settings): TicketSpec {
  return {
    kind: 'ticket',
    role: Role.Review,
    fix: false,
    url: pr.url,
    lines: [`Repo: ${clone}`, `Worktree: ${worktree} (detached at the PR's head, ${sha.slice(0, 12)})`],
    hub: [MADE_WORKTREE],
    name: `review ${refOf(pr)}`,
    cwd: worktree,
    model: v['tickets.review.model'],
    mode: v['tickets.review.mode'],
    effort: v['tickets.review.effort'],
    readOnly: [clone, worktree],
  }
}

export type ReviewAgentsWorld = {
  run: Runner
  start: (spec: TicketSpec, id: string) => Promise<{ err: string; jobId: string }>
  settings: () => Settings
  file: string
  now: () => number
  log: Pick<Logger, 'info' | 'warn' | 'error' | 'debug'>
}

export type ReviewAgents = {
  check: (hosts: readonly HostResult[], checkouts: ReadonlyMap<string, string>) => Promise<void>
  states: () => Map<string, ReviewState>
}

export function reviewAgents(w: ReviewAgentsWorld): ReviewAgents {
  const starting = new Set<string>()
  const missed = new Map<string, ReviewState & { at: number }>()
  let started = readStarted(w.file, w.log)

  const git = async (args: string[]): Promise<string> => {
    const r = await w.run(['git', ...args], { timeout: 120_000 })
    if (!r.ok) throw new Error(r.err || `git ${args[0]} exited ${r.exit}`)
    return r.out.trim()
  }

  async function remoteOf(clone: string, pr: Pr): Promise<string> {
    const want = repoKey(pr.host, pr.repo)
    const lines = (await git(['-C', clone, 'remote', '-v'])).split('\n')
    const hit = lines.map(l => l.split(/\s+/)).find(([, url]) => url && remoteKey(url) === want)
    if (!hit) throw new Error(`no remote of ${clone} is ${want}`)
    return hit[0]
  }

  async function prepare(clone: string, pr: Pr): Promise<{ worktree: string; sha: string }> {
    const remote = await remoteOf(clone, pr)
    await git(['-C', clone, 'fetch', '--quiet', remote, headRef(pr)])
    const sha = await git(['-C', clone, 'rev-parse', '--verify', 'FETCH_HEAD^{commit}'])
    const worktree = reviewWorktree(clone, pr)
    if (existsSync(worktree)) await git(['-C', worktree, 'checkout', '--quiet', '--detach', sha])
    else await git(['-C', clone, 'worktree', 'add', '--quiet', '--detach', worktree, sha])
    return { worktree, sha }
  }

  async function startOne(pr: Pr, clone: string): Promise<void> {
    const began = w.now()
    w.log.debug('review agent starting', { id: pr.url, cwd: clone })
    let err = ''
    let job = ''
    try {
      const { worktree, sha } = await prepare(clone, pr)
      const r = await w.start(reviewSpec(pr, clone, worktree, sha, w.settings()), pr.url)
      err = r.err
      job = r.jobId
    } catch (e) {
      err = e instanceof Error ? e.message : String(e)
    }
    if (err) {
      missed.set(pr.url, { state: 'failed', note: t('monitors.reviewAgents.failed', { err }), at: w.now() })
      w.log.error('review agent not started', { id: pr.url, err, ms: w.now() - began })
      return
    }
    missed.delete(pr.url)
    const at = w.now()
    started = updateStateFile(
      { file: w.file, parse: startedOf },
      onDisk => Object.fromEntries([...Object.entries(onDisk).filter(([, r]) => at - r.at < KEEP_MS), [pr.url, { at, job }]]),
      true,
    )
    w.log.info('review agent started', { id: pr.url, job, ms: at - began })
  }

  async function check(hosts: readonly HostResult[], checkouts: ReadonlyMap<string, string>): Promise<void> {
    const now = w.now()
    const recent = (url: string) => {
      const m = missed.get(url)
      return m?.state === 'failed' && now - m.at < RETRY_MS
    }
    const due = reviewsDue(hosts, w.settings().automations, now, started, url => starting.has(url) || recent(url))
    const go: Promise<void>[] = []
    for (const pr of due) {
      const clone = checkouts.get(repoKey(pr.host, pr.repo))
      if (!clone) {
        if (missed.get(pr.url)?.state !== 'no-clone') w.log.info('review agent skipped', { id: pr.url, why: 'no clone' })
        missed.set(pr.url, { state: 'no-clone', note: t('monitors.reviewAgents.noClone', { repo: pr.repo }), at: now })
        continue
      }
      if (starting.size >= MOST_STARTS) break
      starting.add(pr.url)
      go.push(startOne(pr, clone).finally(() => starting.delete(pr.url)))
    }
    await Promise.all(go)
  }

  function states(): Map<string, ReviewState> {
    const out = new Map<string, ReviewState>()
    for (const [url, m] of missed) out.set(url, { state: m.state, note: m.note })
    for (const url of Object.keys(started)) out.set(url, { state: 'started', note: t('monitors.reviewAgents.started') })
    return out
  }

  return { check, states }
}
