import { join } from 'node:path'

import type { ForgeId } from '../../core/forge.ts'
import { monitorsDir } from '../monitors/attach.ts'
import { readCache } from '../monitors/cache.ts'
import type { HostResult } from '../monitors/forge.ts'
import type { Settings } from '../../settings/catalog.ts'

const NoMark = { Off: 'off', Stale: 'stale', Absent: 'absent', Unread: 'unread' } as const
type NoMark = (typeof NoMark)[keyof typeof NoMark]
export type Shared = { mark: string } | { why: NoMark }

export type Where = { forge: ForgeId; host: string; project: string; n: number }

const POLL_KEY = { gh: 'monitors.githubPoll', gl: 'monitors.gitlabPoll' } as const

export function sharedMark(hosts: readonly HostResult[], where: Where, v: Pick<Settings, 'monitors.githubPoll' | 'monitors.gitlabPoll'>, now: number): Shared {
  const host = where.host.toLowerCase()
  const read = hosts.find(h => h.forge === where.forge && h.host.toLowerCase() === host)
  if (!read) return { why: NoMark.Off }
  if (!read.ok || now - read.at > 2 * v[POLL_KEY[where.forge]] * 1000 + 60_000) return { why: NoMark.Stale }
  const project = where.project.toLowerCase()
  const pr = read.prs.find(p => p.number === where.n && typeof p.repo === 'string' && p.repo.toLowerCase() === project)
  if (!pr) return { why: NoMark.Absent }
  return pr.mark ? { mark: pr.mark } : { why: NoMark.Unread }
}

export const cacheFile = (): string => join(monitorsDir(), 'cache.json')

export const cachedHosts = (file = cacheFile()): HostResult[] => readCache(file).prs
