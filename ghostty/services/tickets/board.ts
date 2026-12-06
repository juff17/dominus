// A Tickets board: its model, which dominusd keeps (the setup, the sprint,
// the links to each ticket's agents), and a popup's state, which is the model
// as the API gave it plus the popup's own screen, cursor and notes. What the
// popup's keys do to it is viewer/tickets/keys.ts.

import type { Agent } from '../../agents/classify.ts'
import { ROLES, Role } from '../../agents/launch.ts'
import type { Board, BoardChoice, Person, Ticket, Why } from './tracker.ts'
import { JIRA_NEEDED, type JiraKey } from '../../settings/env.ts'
import type { Note } from '../../core/note.ts'

// setup: something is missing, or the check is running. picker: choosing the
// board. board: the sprint.
export type Screen = 'setup' | 'picker' | 'board'
export type { Note, Tone } from '../../core/note.ts'

// The setup screen's lines: each .env key, the board, the MCP, and the
// /myself check once the rest is there.
export type Setup = {
  env: Record<JiraKey, boolean>
  board: string
  team: string
  mcp: boolean | null
  check: { state: 'idle' | 'running' | 'ok' | 'failed'; name?: string; why?: Why; err?: string }
}

export type Picker = { query: string; searched: string; state: 'loading' | 'ok' | 'failed'; boards: BoardChoice[]; sel: number; err?: string; why?: Why }

// A ticket's agent: its session's name, which dominusd lists as a bg agent's
// title. A ticket has at most one agent of each role.
export type Link = { name: string; at: number }
export type Links = Partial<Record<Role, Link>>

export type Fetch = { state: 'idle' | 'loading' | 'failed'; why?: Why; err?: string; retryAfter?: number; at: number }

// How much of the wait Jira asked for (a 429's Retry-After, in seconds) is
// left, in ms: 0 once it's over, or when it asked for none.
export function waitLeft(f: Fetch, now: number): number {
  if (f.state !== 'failed' || f.why !== 'limited') return 0
  return Math.max(0, f.at + (f.retryAfter ?? 30) * 1000 - now)
}

// The links on disk with this popup's on top, a role's newer link winning,
// less those older than keepFrom. Another popup may have linked an agent
// since this one read the file.
export function mergeLinks(onDisk: Record<string, Links>, mine: Record<string, Links>, keepFrom: number): Record<string, Links> {
  const out: Record<string, Links> = {}
  for (const key of new Set([...Object.keys(onDisk), ...Object.keys(mine)])) {
    const links: Links = {}
    for (const role of ROLES) {
      const a = onDisk[key]?.[role]
      const b = mine[key]?.[role]
      const newer = a && b ? (b.at >= a.at ? b : a) : (a ?? b)
      if (newer && newer.at >= keepFrom) links[role] = newer
    }
    if (Object.keys(links).length) out[key] = links
  }
  return out
}

// What the start line says each role will run with: Settings › Tickets'.
export type RolePrefs = { model: string; effort: string }
export type Prefs = { showDone: boolean; folder: string; roles: Record<Role, RolePrefs> }

// Starting an agent on a ticket asks first: which role (a), then for a
// reviewer or tester whether it may fix what it finds, then for a worker y/n.
export type Confirm = { key: string; step: 'role' } | { key: string; step: 'mode'; role: Role } | { key: string; step: 'start'; role: Role }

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
}

// A popup's: the model and its own screen.
export type TicketsState = TicketsModel & {
  screen: Screen
  picker: Picker | null
  // The lane (0 Unassigned, 1 Mine), the column and the card focused.
  lane: number
  col: number
  row: number
  // The first column shown, when they don't all fit.
  firstCol: number
  confirm: Confirm | null
  note: Note | null
  // Whether dominusd has answered once: until then the setup it shows is
  // the popup's guess, not your .env.
  heard: boolean
}

export type Act =
  | { do: 'open'; url: string; key: string }
  | { do: 'start'; ticket: Ticket; role: Role; fix: boolean }
  | { do: 'go'; agent: Agent; key: string }
  | { do: 'refresh'; fresh?: boolean }
  | { do: 'settings' }
  | { do: 'env' }
  | { do: 'check' }
  | { do: 'search'; query: string }
  | { do: 'pick'; board: BoardChoice; query: string }
  | { do: 'quit' }

export const LANES = ['unassigned', 'mine'] as const

export const startModel = (setup: Setup, prefs: Prefs): TicketsModel => ({
  setup,
  board: null,
  me: null,
  fetchedAt: 0,
  fetch: { state: 'idle', at: 0 },
  links: {},
  agents: [],
  prefs,
})

export function start(setup: Setup, prefs: Prefs): TicketsState {
  return {
    ...startModel(setup, prefs),
    screen: 'setup',
    picker: null,
    lane: 0,
    col: 0,
    row: 0,
    firstCol: 0,
    confirm: null,
    note: null,
    heard: false,
  }
}

// What's still needed before the board can show, by name: the .env keys, then
// the board.
export function missing(setup: Setup): string[] {
  const env = JIRA_NEEDED.filter(k => !setup.env[k])
  return [...env, ...(setup.board ? [] : ['board'])]
}

// The board shows once nothing's missing and the check passed or a board was
// shown before (the cache).
export function screenFor(s: Pick<TicketsState, 'picker' | 'setup' | 'board'>): Screen {
  if (s.picker) return 'picker'
  if (missing(s.setup).length) return 'setup'
  if (s.board || s.setup.check.state === 'ok') return 'board'
  return 'setup'
}

// A lane's tickets in one column, in the tracker's order.
export const laneTickets = (b: Board, lane: number): Ticket[] => (lane === 0 ? b.unassigned : b.mine)
export const columnTickets = (b: Board, lane: number, col: number): Ticket[] => {
  const id = b.columns[col]?.id
  return laneTickets(b, lane).filter(t => t.column === id)
}

// A Done column with Show Done off holds nothing to pick.
export const pickable = (s: TicketsState, col: number): boolean => !!s.board && (s.prefs.showDone || s.board.columns[col]?.phase !== 'done')

export function selected(s: TicketsState): Ticket | null {
  if (!s.board || !pickable(s, s.col)) return null
  return columnTickets(s.board, s.lane, s.col)[s.row] ?? null
}

// The ticket's agent of a role, as dominusd lists it now; null when it has
// ended or there's none.
export function agentOf(s: Pick<TicketsState, 'links' | 'agents'>, key: string, role: Role = Role.Work): Agent | null {
  const link = s.links[key]?.[role]
  if (!link) return null
  return s.agents.find(a => a.kind === 'bg' && a.title === link.name) ?? null
}

// The order a card's agents are shown and ↵ picks one in: the one that needs
// you first, then the busy ones.
const URGENCY: Record<Agent['state'], number> = { needs: 0, working: 1, idle: 2, done: 3 }

// A ticket's live agents, most urgent first, the worker first among equals.
export function agentsOf(s: Pick<TicketsState, 'links' | 'agents'>, key: string): { role: Role; agent: Agent }[] {
  const live = ROLES.flatMap(role => {
    const agent = agentOf(s, key, role)
    return agent ? [{ role, agent }] : []
  })
  return live.sort((a, b) => URGENCY[a.agent.state] - URGENCY[b.agent.state])
}

// Keeps the focus on a ticket that's still there after a refresh, and in
// range otherwise.
export function clampFocus(s: TicketsState, keep?: string): void {
  const b = s.board
  if (!b) return
  if (keep) {
    for (const lane of [s.lane, 1 - s.lane]) {
      const t = laneTickets(b, lane).find(x => x.key === keep)
      if (!t) continue
      const col = b.columns.findIndex(c => c.id === t.column)
      s.lane = lane
      if (!pickable(s, col)) {
        // Moved to a collapsed Done column (its worker finished it): the
        // cursor stays in the nearest column it can pick from.
        s.col = nearestPickable(s, col)
        s.row = 0
        return
      }
      s.col = col
      s.row = columnTickets(b, lane, col).findIndex(x => x.key === keep)
      return
    }
  }
  s.col = Math.max(0, Math.min(b.columns.length - 1, s.col))
  const near = nearestStop(s, b, s.lane, s.col)
  if (near >= 0) s.col = near
  const n = columnTickets(b, s.lane, s.col).length
  s.row = Math.max(0, Math.min(Math.max(0, n - 1), s.row))
}

// The pickable column nearest `col`, the ones before it first; `col` when
// there's none.
function nearestPickable(s: TicketsState, col: number): number {
  const n = s.board?.columns.length ?? 0
  for (let d = 1; d < n; d++) {
    if (col - d >= 0 && pickable(s, col - d)) return col - d
    if (col + d < n && pickable(s, col + d)) return col + d
  }
  return col
}

// The first card on the board, Unassigned first: where the cursor starts.
export function firstCard(s: TicketsState): void {
  const b = s.board
  if (!b) return
  s.lane = 0
  s.col = 0
  s.row = 0
  for (const lane of [0, 1])
    for (let col = 0; col < b.columns.length; col++)
      if (pickable(s, col) && columnTickets(b, lane, col).length) {
        s.lane = lane
        s.col = col
        s.row = 0
        return
      }
}

// The model's: a board read.
export function takeBoard(m: TicketsModel, board: Board, at: number): void {
  m.board = board
  m.fetchedAt = at
  m.fetch = { state: 'idle', at }
}

// A popup's: the board read, the cursor kept on its card.
export function setBoard(s: TicketsState, board: Board, at: number): void {
  const keep = selected(s)?.key
  const first = !s.board
  takeBoard(s, board, at)
  if (first && !keep) firstCard(s)
  else clampFocus(s, keep)
  s.screen = screenFor(s)
}

// A column ← or → can stop on in a lane: one whose cards show and that has
// one, so the focus is always on a card. A hidden Done column or an empty
// one would leave nothing lit, and the focus would seem lost.
export const stop = (s: TicketsState, b: Board, lane: number, col: number): boolean => pickable(s, col) && columnTickets(b, lane, col).length > 0

// The nearest column the focus can stop on, this one first, then the next
// either side (right before left at the same distance); -1 when the lane has
// none.
export function nearestStop(s: TicketsState, b: Board, lane: number, col: number): number {
  for (let d = 0; d < b.columns.length; d++)
    for (const c of [col + d, col - d]) if (c >= 0 && c < b.columns.length && stop(s, b, lane, c)) return c
  return -1
}
