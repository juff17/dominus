import type { Agent } from '../../agents/classify.ts'
import { How, type Past } from '../../agents/history.ts'
import { ROLES, Role } from '../../agents/launch.ts'
import { type AgentPr, type RemotesOf, prsOfAgent } from '../../clients/forge/agent-prs.ts'
import type { Pipeline } from '../../clients/forge/checks.ts'
import { BranchState, type HostResult, type Pr, type Reviews } from '../../clients/forge/prs.ts'
import { type Link, type Links, isLinked } from './board.ts'
import { sameUrl } from '../../core/pr-label.ts'
import { PrState } from '../../clients/forge/pr-state.ts'

export type PrMark = AgentPr & { state: PrState; at: number }

type PrView = {
  url: string
  ref: string
  repo: string
  title: string
  state: PrState
  at: number
  isDraft: boolean
  isLive: boolean
  pipeline: Pipeline | null
  reviews: Reviews | null
  behind: number | null
  hasConflict: boolean
  monitors: PrMonitor[]
}

export type PrMonitor = { key: string; kind: string; state: string }

export type Ended = { id: string; how: How; at: number; branch: string; hasFolder: boolean }

export type TrailWorld = {
  live: (link: Link) => Agent | undefined
  pasts: readonly Past[]
  hosts: readonly HostResult[]
  remotes: RemotesOf
  now: number
}

const PAST_SLACK_MS = 60_000

export function pastOf(link: Link, pasts: readonly Past[]): Past | undefined {
  const mine = pasts.filter(p => (link.jobId ? p.jobId === link.jobId : p.title === link.name && p.startedAt >= link.at - PAST_SLACK_MS))
  return mine.sort((a, b) => b.endedAt - a.endedAt)[0]
}

function placeOf(link: Link, w: TrailWorld): { cwd: string; branch: string } | null {
  const a = w.live(link)
  if (a?.branch && a.cwd) return { cwd: a.cwd, branch: a.branch }
  const p = pastOf(link, w.pasts)
  return p?.branch && p.cwd ? { cwd: p.cwd, branch: p.branch } : null
}

export const isOnlyMine = (role: Role, key: string, branch: string): boolean => role === Role.Work && !branch.toLowerCase().includes(key.toLowerCase())

function markLink(link: Link, key: string, role: Role, w: TrailWorld): Link | null {
  const where = placeOf(link, w)
  if (!where) return null
  const found = prsOfAgent(where, w.hosts, w.remotes, p => p.mine || !isOnlyMine(role, key, where.branch))
  if (!found.length) return null
  const marks = [...(link.prs ?? [])]
  let changed = false
  for (const pr of found) {
    const i = marks.findIndex(m => sameUrl(m.url) === sameUrl(pr.url))
    if (i < 0) {
      marks.push({ ...pr, state: PrState.Open, at: w.now })
      changed = true
    } else if (marks[i].state !== PrState.Open || marks[i].title !== pr.title) {
      marks[i] = { ...marks[i], title: pr.title, state: PrState.Open }
      changed = true
    }
  }
  return changed ? { ...link, prs: marks } : null
}

export function markLinks(links: Record<string, Links>, w: TrailWorld): Record<string, Links> | null {
  let out: Record<string, Links> | null = null
  for (const [key, roles] of Object.entries(links))
    for (const role of ROLES) {
      const link = roles[role]
      const next = link && markLink(link, key, role, w)
      if (!next) continue
      out ??= { ...links }
      out[key] = { ...out[key], [role]: next }
    }
  return out
}

export const reviewedUrls = (links: Record<string, Links>, a: Pick<Agent, 'kind' | 'title' | 'jobId'>): string[] =>
  Object.values(links)
    .filter(l => l.review && isLinked(a, l.review))
    .flatMap(l => ROLES.flatMap(role => (l[role]?.prs ?? []).map(p => p.url)))

const hostOf = (hosts: readonly HostResult[], m: Pick<PrMark, 'forge' | 'host'>): HostResult | undefined => hosts.find(h => h.forge === m.forge && h.host.toLowerCase() === m.host.toLowerCase())

export function goneMarks(links: Record<string, Links>, hosts: readonly HostResult[]): PrMark[] {
  const out = new Map<string, PrMark>()
  for (const roles of Object.values(links))
    for (const role of ROLES)
      for (const m of roles[role]?.prs ?? []) {
        if (m.state !== PrState.Open) continue
        const h = hostOf(hosts, m)
        if (!h?.ok || h.prs.some(p => sameUrl(p.url) === sameUrl(m.url))) continue
        out.set(sameUrl(m.url), m)
      }
  return [...out.values()]
}

export function settleMark(links: Record<string, Links>, url: string, state: PrState): Record<string, Links> | null {
  let out: Record<string, Links> | null = null
  const u = sameUrl(url)
  for (const [key, roles] of Object.entries(links))
    for (const role of ROLES) {
      const link = roles[role]
      if (!link?.prs?.some(m => sameUrl(m.url) === u && m.state !== state)) continue
      out ??= { ...links }
      out[key] = { ...out[key], [role]: { ...link, prs: link.prs.map(m => (sameUrl(m.url) === u ? { ...m, state } : m)) } }
    }
  return out
}

export function prView(links: Links | undefined, hosts: readonly HostResult[], monitors: (url: string) => PrMonitor[]): PrView | null {
  const marks = ROLES.flatMap(r => links?.[r]?.prs ?? [])
  const newest = marks.sort((a, b) => b.at - a.at || b.number - a.number)[0]
  if (!newest) return null
  const live: Pr | undefined = newest.state === PrState.Open ? hostOf(hosts, newest)?.prs.find(p => sameUrl(p.url) === sameUrl(newest.url)) : undefined
  return {
    url: newest.url,
    ref: newest.ref,
    repo: newest.repo,
    title: live?.title ?? newest.title,
    state: newest.state,
    at: newest.at,
    isDraft: live?.draft ?? false,
    isLive: !!live,
    pipeline: live?.pipeline ?? null,
    reviews: live?.reviews ?? null,
    behind: live?.branch.state === BranchState.Behind ? (live.branch.behind ?? 0) : null,
    hasConflict: live?.branch.state === BranchState.Conflict,
    monitors: newest.state === PrState.Open ? monitors(newest.url) : [],
  }
}

export function endedOf(links: Links | undefined, w: Pick<TrailWorld, 'live' | 'pasts'>): Partial<Record<Role, Ended>> {
  const out: Partial<Record<Role, Ended>> = {}
  for (const role of ROLES) {
    const link = links?.[role]
    if (!link || w.live(link)) continue
    const p = pastOf(link, w.pasts)
    out[role] = p ? { id: p.id, how: p.how, at: p.endedAt, branch: p.branch, hasFolder: p.hasFolder } : { id: '', how: How.Closed, at: 0, branch: '', hasFolder: false }
  }
  return out
}

export const liveOf =
  (agents: readonly Agent[]) =>
  (link: Link): Agent | undefined =>
    agents.find(a => isLinked(a, link))
