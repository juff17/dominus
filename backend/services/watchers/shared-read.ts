// What dominusd last read of a PR, for its babysit's watcher. dominusd reads
// every PR of yours on a forge in one go, each Settings › PRs interval
// (monitors/model.ts poll), and keeps the answer in the Monitors cache with a
// mark on each PR (monitors/forge.ts). A watcher reads its PR from the host
// only when that mark moved, so the babysits share one read rather than each
// making its own calls every poll.

import { join } from 'node:path'

import type { ForgeId } from '../../core/forge.ts'
import { monitorsDir } from '../monitors/attach.ts'
import { readCache } from '../monitors/cache.ts'
import type { HostResult } from '../monitors/forge.ts'
import type { Settings } from '../../settings/catalog.ts'

// Why there's no mark to go by. off: dominusd doesn't read the host
// (switched off, or not in Settings › PRs). stale: its last good read is
// older than two intervals and a minute, as when dominusd isn't running.
// absent: the read has no such open PR of yours (it merged or closed, or
// it isn't yours to review). unread: part of the PR couldn't be read.
export type NoMark = 'off' | 'stale' | 'absent' | 'unread'
export type Shared = { mark: string } | { why: NoMark }

export type Where = { forge: ForgeId; host: string; project: string; n: number }

const POLL_KEY = { gh: 'monitors.githubPoll', gl: 'monitors.gitlabPoll' } as const

// The mark dominusd's last read gave the PR, or why there's none.
export function sharedMark(hosts: readonly HostResult[], where: Where, v: Pick<Settings, 'monitors.githubPoll' | 'monitors.gitlabPoll'>, now: number): Shared {
  const host = where.host.toLowerCase()
  const read = hosts.find(h => h.forge === where.forge && h.host.toLowerCase() === host)
  if (!read) return { why: 'off' }
  if (!read.ok || now - read.at > 2 * v[POLL_KEY[where.forge]] * 1000 + 60_000) return { why: 'stale' }
  const project = where.project.toLowerCase()
  // The cache's outline is checked as it's read, not each PR in it.
  const pr = read.prs.find(p => p.number === where.n && typeof p.repo === 'string' && p.repo.toLowerCase() === project)
  if (!pr) return { why: 'absent' }
  return pr.mark ? { mark: pr.mark } : { why: 'unread' }
}

export const cacheFile = (): string => join(monitorsDir(), 'cache.json')

// The hosts as the Monitors cache holds them. A cache that's missing or
// unreadable holds none, which reads as off.
export const cachedHosts = (file = cacheFile()): HostResult[] => readCache(file).prs
