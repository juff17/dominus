// dominusd's Tickets board through its API, for the Alt+J popup: the board as
// dominusd last fetched it, and refreshing it, searching and picking a board
// and starting a ticket's agent. Each answer is a Result for the footer.

import type { Role } from '../../agents/launch.ts'
import { type Caller, request } from '../remote.ts'
import type { Result } from '../result.ts'
import { type Fetch, type Links, type Setup, type TicketsState, screenFor, setBoard } from './board.ts'
import type { Board, BoardChoice, Person, Sprint, Ticket } from './tracker.ts'

type Listed = Ticket & { lane: 'unassigned' | 'mine'; agents: unknown }

// GET /v1/tickets, as dominusd answers it.
export type TicketsView = {
  missing: string[]
  setup: Setup & { envFile: string }
  fetch: Fetch
  fetchedAt: number
  me: Person | null
  showDone: boolean
  board: (Omit<Board, 'unassigned' | 'mine' | 'next'> & { next: Sprint | null }) | null
  links: Record<string, Links>
  tickets: Listed[]
}

const failed = <T>(r: Result): Result<T> => r as Result<T>

export async function ticketsOverApi(c: Caller): Promise<Result<TicketsView>> {
  const r = await request<TicketsView>(c, 'GET', '/v1/tickets')
  return r.isOk && r.data ? r : failed(r)
}

const ticketOf = ({ lane: _, agents: __, ...ticket }: Listed): Ticket => ticket

// The board as dominusd has it, into the popup's state, which keeps its own
// cursor, picker, confirm and note.
export function applyTickets(s: TicketsState, v: TicketsView): void {
  s.setup = { env: v.setup.env, board: v.setup.board, team: v.setup.team, mcp: v.setup.mcp, check: v.setup.check }
  s.me = v.me
  s.links = v.links
  s.prefs = { ...s.prefs, showDone: v.showDone }
  if (v.board) {
    const { next, ...board } = v.board
    const lane = (l: Listed['lane']) => v.tickets.filter(x => x.lane === l).map(ticketOf)
    setBoard(s, { ...board, ...(next ? { next } : {}), unassigned: lane('unassigned'), mine: lane('mine') }, v.fetchedAt)
  } else {
    s.board = null
    s.fetchedAt = 0
  }
  s.fetch = v.fetch
  s.screen = screenFor(s)
}

// fresh asks Jira for the board's columns and sprint again too.
export const refreshOverApi = (c: Caller, fresh: boolean): Promise<Result> => request(c, 'POST', `/v1/tickets/refresh?wait=true${fresh ? '' : '&fresh=false'}`)

export async function boardsOverApi(c: Caller, query: string): Promise<Result<BoardChoice[]>> {
  const r = await request<{ boards: BoardChoice[] }>(c, 'GET', `/v1/tickets/boards?q=${encodeURIComponent(query)}`)
  return r.isOk && r.data ? { ...r, data: r.data.boards } : failed(r)
}

export const pickOverApi = (c: Caller, b: BoardChoice): Promise<Result> =>
  request(c, 'PUT', '/v1/tickets/board?wait=true', { boardId: b.id, name: b.name, project: b.project })

export const startOverApi = (c: Caller, key: string, role: Role, fix: boolean): Promise<Result> =>
  request(c, 'POST', `/v1/tickets/${encodeURIComponent(key)}/agents?wait=true`, { role, isFix: fix })
