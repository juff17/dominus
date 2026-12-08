// What dominusd keeps of Monitors between runs (the PR list, the pipelines,
// the gates you skipped and the pipelines you dismissed), and which hosts and
// projects it asks.

import { isRecord } from '../../core/json.ts'
import { errorMessage, logger } from '../../core/log.ts'
import type { Settings } from '../../settings/catalog.ts'
import type { ForgeId } from '../../core/forge.ts'
import type { HostResult } from './forge.ts'
import type { PipeHost, PipeQuery, PrSource } from './pipelines.ts'
import { type RunRow, parsePrUrl } from './rows.ts'
import { readStateFile, writeStateFile } from '../../core/state-file.ts'

const log = logger('monitors')

export type HostSettings = Pick<Settings, 'monitors.github' | 'monitors.githubHosts' | 'monitors.gitlab' | 'monitors.gitlabHosts'>

// Only a forge that's switched on is asked; its hosts stay saved while it's off.
export const configuredHosts = (v: HostSettings): { forge: ForgeId; host: string }[] => [
  ...(v['monitors.github'] ? v['monitors.githubHosts'] : []).map(host => ({ forge: 'gh' as const, host })),
  ...(v['monitors.gitlab'] ? v['monitors.gitlabHosts'] : []).map(host => ({ forge: 'gl' as const, host })),
]

// What a host switched off since the last fetch still had is left out.
export const inUse = <H extends { forge: string; host: string }>(hosts: readonly H[], v: HostSettings): H[] => {
  const want = configuredHosts(v)
  return hosts.filter(h => want.some(x => x.forge === h.forge && x.host === h.host))
}

// What it keeps, in one file: the PR list, and the
// pipelines with the gates you skipped and the pipelines you dismissed.
export type PipesCache = { hosts: PipeHost[]; skipped: Record<string, string>; dismissed: string[] }
export type Cache = { prs: HostResult[]; pipes: PipesCache }

// We wrote the cache, so only its outline is checked: one that parses to
// something else is from another version, and the next fetch replaces it.
const isHost = (v: unknown, list: 'prs' | 'pipes'): boolean =>
  isRecord(v) && (v.forge === 'gh' || v.forge === 'gl') && typeof v.host === 'string' && Array.isArray(v[list]) && typeof v.ok === 'boolean'
const isHostResult = (v: unknown): v is HostResult => isHost(v, 'prs')
const isPipeHost = (v: unknown): v is PipeHost => isHost(v, 'pipes')

function cacheOf(v: unknown): Cache {
  const none: Cache = { prs: [], pipes: { hosts: [], skipped: {}, dismissed: [] } }
  if (!isRecord(v)) return none
  const p = isRecord(v.pipelines) ? v.pipelines : {}
  const skipped = isRecord(p.skipped) ? Object.fromEntries(Object.entries(p.skipped).filter((e): e is [string, string] => typeof e[1] === 'string')) : {}
  const dismissed = Array.isArray(p.dismissed) ? p.dismissed.filter((k): k is string => typeof k === 'string') : []
  return {
    prs: Array.isArray(v.prs) ? v.prs.filter(isHostResult) : [],
    pipes: { hosts: Array.isArray(p.hosts) ? p.hosts.filter(isPipeHost) : [], skipped, dismissed },
  }
}

export const readCache = (file: string): Cache => readStateFile({ file, parse: cacheOf, log, unreadable: 'cache unreadable' })

export type Cached = { hosts: readonly HostResult[]; pipes: { hosts: readonly PipeHost[]; skipped: Readonly<Record<string, string>>; dismissed: ReadonlySet<string> } }

export function writeCache(file: string, s: Cached): void {
  const value = { v: 1, prs: s.hosts, pipelines: { hosts: s.pipes.hosts, skipped: s.pipes.skipped, dismissed: [...s.pipes.dismissed] } }
  try {
    writeStateFile(file, value)
  } catch (err) {
    log.warn('cache not written', { path: file, err: errorMessage(err) })
  }
}

// With no projects in Settings, a host's are those of the open PRs it
// lists. The PRs a running pr-babysit monitor watches are added on top.
export function pipeQueries(
  v: HostSettings & Pick<Settings, 'monitors.pipelines.projects' | 'monitors.pipelines.refs'>,
  prHosts: readonly HostResult[],
  running: readonly RunRow[],
  fromPrs: boolean,
): PipeQuery[] {
  const configured = v['monitors.pipelines.projects']
  const watched: PrSource[] = fromPrs
    ? running.flatMap(r => {
        const ref = r.kind === 'pr' && r.m.state !== 'ended' && !r.standIn && r.url ? parsePrUrl(r.url) : null
        return ref ? [{ forge: ref.forge, host: ref.host, project: ref.repo, number: ref.number, url: r.url }] : []
      })
    : []
  return configuredHosts(v).flatMap(({ forge, host }) => {
    const projects = configured.length
      ? configured.filter(p => p.toLowerCase().startsWith(`${host.toLowerCase()}/`)).map(p => p.slice(host.length + 1))
      : [...new Set(prHosts.filter(h => h.forge === forge && h.host === host).flatMap(h => h.prs.map(pr => pr.repo)))]
    const prs = watched.filter(p => p.forge === forge && p.host === host.toLowerCase())
    const unique = [...new Map(prs.map(p => [p.url, p])).values()]
    return projects.length || unique.length ? [{ forge, host, projects, refs: v['monitors.pipelines.refs'], prs: unique }] : []
  })
}
