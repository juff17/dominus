import { type Agent, AgentKind } from '../../agents/classify.ts'
import { isRecord } from '../../core/json.ts'
import { isAfter } from '../../core/steady.ts'
import { ROLES, Role } from '../../agents/launch.ts'
import { type Board, type Person, type Ticket, Why } from '../../clients/jira/tracker.ts'
import { JIRA_NEEDED, type JiraKey } from '../../settings/env.ts'
import type { PrMark } from './trail.ts'

export const CheckState = { Idle: 'idle', Running: 'running', Ok: 'ok', Failed: 'failed' } as const
export type CheckState = (typeof CheckState)[keyof typeof CheckState]
export type Setup = {
  env: Record<JiraKey, boolean>
  board: string
  boardName: string
  mcp: boolean | null
  check: { state: CheckState; name?: string; why?: Why; err?: string }
}

export type Link = { name: string; at: number; jobId?: string; prs?: PrMark[] }
export type Links = Partial<Record<Role, Link>>

const isMark = (v: unknown): v is PrMark =>
  isRecord(v) && (v.forge === 'gh' || v.forge === 'gl') && ['host', 'repo', 'url', 'title', 'ref'].every(k => typeof v[k] === 'string') && typeof v.number === 'number' && typeof v.at === 'number' && (v.state === 'open' || v.state === 'merged' || v.state === 'closed')

function linkOf(v: unknown): Link | null {
  if (!isRecord(v) || typeof v.name !== 'string' || typeof v.at !== 'number' || (v.jobId !== undefined && typeof v.jobId !== 'string')) return null
  const prs = Array.isArray(v.prs) ? v.prs.filter(isMark) : []
  return { name: v.name, at: v.at, ...(v.jobId ? { jobId: v.jobId } : {}), ...(prs.length ? { prs } : {}) }
}

export function linksOf(v: unknown): Record<string, Links> {
  if (!isRecord(v)) return {}
  const out: Record<string, Links> = {}
  for (const [key, entry] of Object.entries(v)) {
    const old = linkOf(entry)
    if (old) out[key] = { [Role.Work]: old }
    else if (isRecord(entry)) {
      const links: Links = {}
      for (const role of ROLES) {
        const link = linkOf(entry[role])
        if (link) links[role] = link
      }
      if (Object.keys(links).length) out[key] = links
    }
  }
  return out
}

export const FetchState = { Idle: 'idle', Loading: 'loading', Failed: 'failed' } as const
export type FetchState = (typeof FetchState)[keyof typeof FetchState]
export type Fetch = { state: FetchState; why?: Why; err?: string; retryAfter?: number; at: number }

export function waitLeft(f: Fetch, now: number): number {
  if (f.state !== FetchState.Failed || f.why !== Why.Limited) return 0
  return Math.max(0, f.at + (f.retryAfter ?? 30) * 1000 - now)
}

export function mergeLinks(onDisk: Record<string, Links>, mine: Record<string, Links>, keepFrom: number, isListed: (link: Link) => boolean = () => false, now = Number.POSITIVE_INFINITY): Record<string, Links> {
  const out: Record<string, Links> = {}
  for (const key of new Set([...Object.keys(onDisk), ...Object.keys(mine)])) {
    const links: Links = {}
    for (const role of ROLES) {
      const a = onDisk[key]?.[role]
      const b = mine[key]?.[role]
      const newer = a && b ? (isAfter(a.at, b.at, now) ? a : b) : (a ?? b)
      if (newer && (newer.at >= keepFrom || isListed(newer))) links[role] = newer
    }
    if (Object.keys(links).length) out[key] = links
  }
  return out
}

type RolePrefs = { model: string; effort: string }
export type Prefs = { showDone: boolean; folder: string; roles: Record<Role, RolePrefs> }

export const STARTING_MS = 30_000

type StartFailure = { role: Role; message: string; at: number }

export type TicketsModel = {
  setup: Setup
  board: Board | null
  me: Person | null
  fetchedAt: number
  fetch: Fetch
  links: Record<string, Links>
  agents: Agent[]
  prefs: Prefs
  moving: Record<string, { from: string; to: string }>
  failed: Record<string, StartFailure>
}

export const startModel = (setup: Setup, prefs: Prefs): TicketsModel => ({
  setup,
  board: null,
  me: null,
  fetchedAt: 0,
  fetch: { state: FetchState.Idle, at: 0 },
  links: {},
  agents: [],
  prefs,
  moving: {},
  failed: {},
})

export function missing(setup: Setup): string[] {
  const env = JIRA_NEEDED.filter(k => !setup.env[k])
  return [...env, ...(setup.board ? [] : ['board'])]
}

export function agentOf(s: Pick<TicketsModel, 'links' | 'agents'>, key: string, role: Role = Role.Work): Agent | null {
  const link = s.links[key]?.[role]
  if (!link) return null
  return s.agents.find(a => isLinked(a, link)) ?? null
}

export const isLinked = (a: Pick<Agent, 'kind' | 'title' | 'jobId'>, link: Link): boolean =>
  a.kind === AgentKind.Bg && (link.jobId ? a.jobId === link.jobId : a.title === link.name)

export function ticketsOfAgents(s: Pick<TicketsModel, 'links' | 'agents'>): Record<string, { key: string; role: Role }> {
  const out: Record<string, { key: string; role: Role }> = {}
  for (const [key, links] of Object.entries(s.links))
    for (const role of ROLES) {
      const link = links[role]
      const agent = link && s.agents.find(a => isLinked(a, link))
      if (agent) out[agent.id] = { key, role }
    }
  return out
}

const URGENCY: Record<Agent['state'], number> = { needs: 0, working: 1, idle: 2, done: 3 }

export function agentsOf(s: Pick<TicketsModel, 'links' | 'agents'>, key: string): { role: Role; agent: Agent }[] {
  const live = ROLES.flatMap(role => {
    const agent = agentOf(s, key, role)
    return agent ? [{ role, agent }] : []
  })
  return live.sort((a, b) => URGENCY[a.agent.state] - URGENCY[b.agent.state])
}

export const ticketOf = (b: Board | null, key: string): Ticket | undefined => (b ? [...b.unassigned, ...b.mine].find(x => x.key === key) : undefined)
export function takeBoard(m: TicketsModel, board: Board, at: number): void {
  m.board = board
  m.fetchedAt = at
  m.fetch = { state: FetchState.Idle, at }
  for (const [key, { to }] of Object.entries(m.moving)) {
    const t = ticketOf(board, key)
    if (t) t.column = to
  }
}

export const rolesLinkedTo = (links: Record<string, Links>, jobId: string): { key: string; role: Role }[] =>
  Object.entries(links).flatMap(([key, roles]) => ROLES.flatMap(role => (roles[role]?.jobId === jobId ? [{ key, role }] : [])))

export function relinked(links: Record<string, Links>, key: string, role: Role, jobId: string, at: number): Record<string, Links> | null {
  const had = links[key]?.[role]
  return had ? { ...links, [key]: { ...links[key], [role]: { ...had, at, jobId } } } : null
}
