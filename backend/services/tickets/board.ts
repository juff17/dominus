// A Tickets board's model, which dominusd keeps and serves: the setup, the
// sprint, and the links to each ticket's agents.

import type { Agent } from '../../agents/classify.ts'
import { ROLES, Role } from '../../agents/launch.ts'
import type { Board, Person, Ticket, Why } from './tracker.ts'
import { JIRA_NEEDED, type JiraKey } from '../../settings/env.ts'

// The setup screen's lines: each .env key, the board, the MCP, and the
// /myself check once the rest is there.
export type Setup = {
  env: Record<JiraKey, boolean>
  board: string
  team: string
  mcp: boolean | null
  check: { state: 'idle' | 'running' | 'ok' | 'failed'; name?: string; why?: Why; err?: string }
}

// A ticket's agent: its session's name, which dominusd lists as a bg agent's
// title, and its job when claude --bg printed one, which outlasts a rename.
// A ticket has at most one agent of each role.
export type Link = { name: string; at: number; jobId?: string }
export type Links = Partial<Record<Role, Link>>

export type Fetch = { state: 'idle' | 'loading' | 'failed'; why?: Why; err?: string; retryAfter?: number; at: number }

// How much of the wait Jira asked for (a 429's Retry-After, in seconds) is
// left, in ms: 0 once it's over, or when it asked for none.
export function waitLeft(f: Fetch, now: number): number {
  if (f.state !== 'failed' || f.why !== 'limited') return 0
  return Math.max(0, f.at + (f.retryAfter ?? 30) * 1000 - now)
}

// The links on disk with this process's on top, a role's newer link
// winning, less those older than keepFrom whose agent isn't listed any more:
// a session still listed keeps its ticket. Another process may have linked
// an agent since this one read the file.
export function mergeLinks(onDisk: Record<string, Links>, mine: Record<string, Links>, keepFrom: number, isListed: (link: Link) => boolean = () => false): Record<string, Links> {
  const out: Record<string, Links> = {}
  for (const key of new Set([...Object.keys(onDisk), ...Object.keys(mine)])) {
    const links: Links = {}
    for (const role of ROLES) {
      const a = onDisk[key]?.[role]
      const b = mine[key]?.[role]
      const newer = a && b ? (b.at >= a.at ? b : a) : (a ?? b)
      if (newer && (newer.at >= keepFrom || isListed(newer))) links[role] = newer
    }
    if (Object.keys(links).length) out[key] = links
  }
  return out
}

// What the start line says each role will run with: Settings › Tickets'.
export type RolePrefs = { model: string; effort: string }
export type Prefs = { showDone: boolean; folder: string; roles: Record<Role, RolePrefs> }

// The board's data: what dominusd keeps and serves (GET /v1/tickets).
export type TicketsModel = {
  setup: Setup
  board: Board | null
  me: Person | null
  // When the board was fetched, ms; 0 for never.
  fetchedAt: number
  fetch: Fetch
  links: Record<string, Links>
  agents: Agent[]
  prefs: Prefs
  // Cards dragged to another column whose move Jira hasn't answered yet, by
  // ticket key, as Column.ids. The card shows in `to` meanwhile.
  moving: Record<string, { from: string; to: string }>
}

export const startModel = (setup: Setup, prefs: Prefs): TicketsModel => ({
  setup,
  board: null,
  me: null,
  fetchedAt: 0,
  fetch: { state: 'idle', at: 0 },
  links: {},
  agents: [],
  prefs,
  moving: {},
})

// What's still needed before the board can show, by name: the .env keys, then
// the board.
export function missing(setup: Setup): string[] {
  const env = JIRA_NEEDED.filter(k => !setup.env[k])
  return [...env, ...(setup.board ? [] : ['board'])]
}

// The ticket's agent of a role, as dominusd lists it now; null when it has
// ended or there's none.
export function agentOf(s: Pick<TicketsModel, 'links' | 'agents'>, key: string, role: Role = Role.Work): Agent | null {
  const link = s.links[key]?.[role]
  if (!link) return null
  return s.agents.find(a => isLinked(a, link)) ?? null
}

// Whether a link is to this agent: by its job, or, for a link from before
// jobs were kept, by its name.
export const isLinked = (a: Pick<Agent, 'kind' | 'title' | 'jobId'>, link: Link): boolean =>
  a.kind === 'bg' && (link.jobId ? a.jobId === link.jobId : a.title === link.name)

// The ticket and role each listed agent was started on, by agent id, across
// every link, the board's tickets or not.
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

// The order a card's agents are shown and ↵ picks one in: the one that needs
// you first, then the busy ones.
const URGENCY: Record<Agent['state'], number> = { needs: 0, working: 1, idle: 2, done: 3 }

// A ticket's live agents, most urgent first, the worker first among equals.
export function agentsOf(s: Pick<TicketsModel, 'links' | 'agents'>, key: string): { role: Role; agent: Agent }[] {
  const live = ROLES.flatMap(role => {
    const agent = agentOf(s, key, role)
    return agent ? [{ role, agent }] : []
  })
  return live.sort((a, b) => URGENCY[a.agent.state] - URGENCY[b.agent.state])
}

// The board's ticket with this key, in either lane.
export const ticketOf = (b: Board | null, key: string): Ticket | undefined => (b ? [...b.unassigned, ...b.mine].find(x => x.key === key) : undefined)

// The model's: a board read. A card still moving stays where it was dragged:
// the read may predate the move.
export function takeBoard(m: TicketsModel, board: Board, at: number): void {
  m.board = board
  m.fetchedAt = at
  m.fetch = { state: 'idle', at }
  for (const [key, { to }] of Object.entries(m.moving)) {
    const t = ticketOf(board, key)
    if (t) t.column = to
  }
}
