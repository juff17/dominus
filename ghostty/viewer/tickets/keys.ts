// What each key does in the Tickets popup. Pure: what a key asks of the
// world comes back as an Act, which effects.ts carries out.

import { ROLES, Role } from '../../agents/launch.ts'
import { type Act, type Confirm, type TicketsState, agentOf, agentsOf, columnTickets, missing, nearestStop, screenFor, selected, stop } from '../../services/tickets/board.ts'
import type { Ticket } from '../../services/tickets/tracker.ts'

function move(s: TicketsState, dCol: number, dRow: number): void {
  const b = s.board
  if (!b) return
  if (dCol) {
    let col = s.col + dCol
    // A collapsed Done column has nothing to pick, tickets in it or not, and
    // an empty one nothing to light (stop).
    while (col >= 0 && col < b.columns.length && !stop(s, b, s.lane, col)) col += dCol
    if (col < 0 || col >= b.columns.length) return
    s.col = col
    s.row = Math.min(s.row, Math.max(0, columnTickets(b, s.lane, col).length - 1))
  }
  if (dRow) {
    const n = columnTickets(b, s.lane, s.col).length
    s.row = Math.max(0, Math.min(Math.max(0, n - 1), s.row + dRow))
  }
}

// The other lane, on its nearest card to the column the focus was in; on
// the same column when that lane has no cards to show.
function switchLane(s: TicketsState): void {
  const b = s.board
  if (!b) return
  s.lane = 1 - s.lane
  const col = nearestStop(s, b, s.lane, s.col)
  if (col >= 0) s.col = col
  s.row = Math.min(s.row, Math.max(0, columnTickets(b, s.lane, s.col).length - 1))
}

const LEFT = ['\x1b[D', 'h']
const RIGHT = ['\x1b[C', 'l']
const UP = ['\x1b[A', 'k']
const DOWN = ['\x1b[B', 'j']

// The keys that pick a role in the role step a asks.
export const ROLE_KEYS: Record<Role, string> = { work: 'w', review: 'r', test: 't' }
const roleOfKey = (key: string): Role | undefined => ROLES.find(r => ROLE_KEYS[r] === key)

// A role picked for a ticket: its agent when it has one, else the next
// question. A worker asks y/n; a reviewer or tester asks fix or feedback.
function pickRole(s: TicketsState, ticket: Ticket, role: Role): Act | null {
  const agent = agentOf(s, ticket.key, role)
  if (agent) return { do: 'go', agent, key: ticket.key }
  s.confirm = role === Role.Work ? { key: ticket.key, step: 'start', role } : { key: ticket.key, step: 'mode', role }
  return null
}

function confirmKey(s: TicketsState, c: Confirm, key: string): Act | null {
  const ticket = s.board && [...s.board.unassigned, ...s.board.mine].find(t => t.key === c.key)
  s.confirm = null
  if (!ticket) return null
  if (c.step === 'role') {
    const role = roleOfKey(key)
    return role ? pickRole(s, ticket, role) : null
  }
  if (c.step === 'mode') {
    // ↵ takes the default: the board's tickets are your team's, so fixes.
    if (key === 'f' || key === '\r') return { do: 'start', ticket, role: c.role, fix: true }
    if (key === 'o') return { do: 'start', ticket, role: c.role, fix: false }
    return null
  }
  // Only a reviewer or tester fixes or gives feedback; dominusd refuses
  // isFix for a worker.
  if (key === 'y' || key === 'Y') return { do: 'start', ticket, role: c.role, fix: false }
  return null
}

function boardKey(s: TicketsState, key: string): Act | null {
  if (s.confirm) return confirmKey(s, s.confirm, key)
  if (LEFT.includes(key)) move(s, -1, 0)
  else if (RIGHT.includes(key)) move(s, 1, 0)
  else if (UP.includes(key)) move(s, 0, -1)
  else if (DOWN.includes(key)) move(s, 0, 1)
  else if (key === '\t' || key === '\x1b[Z') switchLane(s)
  else if (key === 'R') return { do: 'refresh' }
  else if (key === 's') return { do: 'settings' }
  else if (key === 'b') return openPicker(s)
  else if (key === 'q' || key === '\x1b') return { do: 'quit' }
  else {
    const t = selected(s)
    if (!t) return null
    if (key === 'o') return { do: 'open', url: t.url, key: t.key }
    if (key === '\r') {
      const first = agentsOf(s, t.key)[0]
      return first ? { do: 'go', agent: first.agent, key: t.key } : { do: 'open', url: t.url, key: t.key }
    }
    if (key === 'a') s.confirm = { key: t.key, step: 'role' }
  }
  return null
}

export function openPicker(s: TicketsState): Act {
  const query = s.setup.team
  s.picker = { query, searched: query, state: 'loading', boards: [], sel: 0 }
  s.screen = 'picker'
  return { do: 'search', query }
}

function pickerKey(s: TicketsState, key: string): Act | null {
  const p = s.picker
  if (!p) return null
  if (key === '\x1b') {
    s.picker = null
    s.screen = screenFor(s)
    return null
  }
  if (UP.slice(0, 1).includes(key)) p.sel = Math.max(0, p.sel - 1)
  else if (DOWN.slice(0, 1).includes(key)) p.sel = Math.min(Math.max(0, p.boards.length - 1), p.sel + 1)
  else if (key === '\r') {
    // A changed name searches first; ↵ again picks.
    if (p.query.trim() !== p.searched || p.state !== 'ok') {
      p.searched = p.query.trim()
      p.state = 'loading'
      p.sel = 0
      return { do: 'search', query: p.searched }
    }
    const board = p.boards[p.sel]
    if (board) return { do: 'pick', board, query: p.searched }
  } else if (key === '\x7f' || key === '\b') p.query = [...p.query].slice(0, -1).join('')
  else if ([...key].length === 1 && key >= ' ' && p.query.length < 100) p.query += key
  return null
}

function setupKey(s: TicketsState, key: string): Act | null {
  if (key === 'q' || key === '\x1b') return { do: 'quit' }
  if (key === 'e') return { do: 'env' }
  if (key === 's') return { do: 'settings' }
  if (key === 'R' || key === 'r') return { do: 'check' }
  if (key === 'b' && !missing({ ...s.setup, board: 'x' }).length) return openPicker(s)
  if (key === '\r' && !missing(s.setup).length && s.setup.check.state === 'ok') {
    s.screen = 'board'
    return { do: 'refresh' }
  }
  return null
}

export function onKey(s: TicketsState, key: string): Act | null {
  s.note = null
  if (s.screen === 'picker') return pickerKey(s, key)
  if (s.screen === 'setup') return setupKey(s, key)
  return boardKey(s, key)
}

export function onPaste(s: TicketsState, text: string): void {
  if (s.screen === 'picker' && s.picker) s.picker.query = (s.picker.query + text.replace(/[\r\n\t]/g, ' ')).slice(0, 100)
}

// Whether Alt+J or a click outside may close it now: not mid-confirm.
export const mayClose = (s: TicketsState): boolean => !s.confirm
