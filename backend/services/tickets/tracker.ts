// The words Tickets, Settings and the agent hand-off use, and the
// one thing that knows a tracker's own: an adapter. Jira is the only one
// today (jira.ts); another tracker is another adapter filling these types.

import { isRecord } from '../../core/json.ts'

// Where a column sits in the flow, from its statuses' categories (Jira's
// new / indeterminate / done).
export type Phase = 'todo' | 'doing' | 'done'

// started: every status in it means work has begun, so an agent may move a
// ticket here (tracker.started below picks one).
export type Column = { id: string; name: string; phase: Phase; statusIds: string[]; started: boolean }

export type Person = { id: string; name: string }

export type Ticket = {
  key: string
  title: string
  url: string
  // Column.id
  column: string
  type: string
  priority?: string
  points?: number
  parent?: string
  assignee?: Person
  // ISO time
  updated: string
}

export type Sprint = { id: string; name: string; ends?: string; starts?: string }

// sprint is null between sprints; next is the earliest planned one then.
// others are active sprints the board also has, which it doesn't show.
export type Board = {
  id: string
  name: string
  sprint: Sprint | null
  next?: Sprint
  others: string[]
  columns: Column[]
  unassigned: Ticket[]
  mine: Ticket[]
}

export type BoardChoice = { id: string; name: string; project: string }

const isColumn = (v: unknown): v is Column =>
  isRecord(v) && typeof v.id === 'string' && typeof v.name === 'string' && typeof v.phase === 'string' && Array.isArray(v.statusIds)
const isTicket = (v: unknown): v is Ticket =>
  isRecord(v) && typeof v.key === 'string' && typeof v.title === 'string' && typeof v.url === 'string' && typeof v.column === 'string'

// A board as a cache kept it: every column and ticket checked, since one
// from an older version would otherwise be drawn as if it were whole.
export function isBoard(v: unknown): v is Board {
  if (!isRecord(v) || typeof v.id !== 'string' || !Array.isArray(v.columns) || !Array.isArray(v.unassigned) || !Array.isArray(v.mine)) return false
  return v.columns.every(isColumn) && v.unassigned.every(isTicket) && v.mine.every(isTicket)
}

// What went wrong, as Tickets shows it: a setting or .env value missing,
// the token refused, the tracker asking us to wait, anything else.
export type Why = 'missing' | 'auth' | 'limited' | 'failed'
// Why a move was refused before anything was written: no transition from the
// ticket's status reaches the column, or every one that does asks for
// fields (named in `fields`) that only the tracker's own screen fills in.
export type Refusal = 'no-transition' | 'needs-fields'
export type Failure = { ok: false; why: Why; err: string; retryAfter?: number; status?: number; refused?: Refusal; fields?: string[] }
export type Result<T> = { ok: true; value: T } | Failure

// What an agent is told about its ticket: the same fields from any tracker,
// so the prompt and the skill read only these.
export type HandoffFacts = {
  provider: string
  key: string
  url: string
  site: string
  assignee: Person
  unassigned: boolean
  started: { name: string; statusIds: string[] } | null
  board: string
  sprint: string
}

// What the repo finder reads about a ticket beyond its card.
export type TicketDetails = { description: string; components: string[]; labels: string[] }

export type Tracker = {
  id: string
  me(): Promise<Result<Person>>
  board(opts?: { fresh?: boolean; reconcile?: string[] }): Promise<Result<Board>>
  boards(name: string): Promise<Result<BoardChoice[]>>
  details(key: string): Promise<Result<TicketDetails>>
  // Moves the ticket to one of these statuses (a column's), through a
  // transition from the status it's in; answers with the status it landed in.
  move(key: string, statusIds: readonly string[]): Promise<Result<{ status: string }>>
}

// The column an agent may move a ticket to: the first one after the last
// to-do column, when all of its statuses mean started.
export function startedColumn(columns: readonly Column[]): Column | undefined {
  let last = -1
  columns.forEach((c, i) => {
    if (c.phase === 'todo') last = i
  })
  const next = columns[last + 1]
  return next?.started ? next : undefined
}

// The ticket as the repo finder reads it (agents/locate.ts).
export function scoutText(ticket: Ticket, more: TicketDetails | null): string {
  return [
    `${ticket.key}: ${ticket.title}`,
    ticket.parent && `Epic: ${ticket.parent}`,
    more?.components.length && `Components: ${more.components.join(', ')}`,
    more?.labels.length && `Labels: ${more.labels.join(', ')}`,
    more?.description && `\n${more.description}`,
  ]
    .filter(Boolean)
    .join('\n')
}

export function handoffFacts(provider: string, site: string, ticket: Ticket, me: Person, board: Board): HandoffFacts {
  const started = startedColumn(board.columns)
  return {
    provider,
    key: ticket.key,
    url: ticket.url,
    site,
    assignee: me,
    unassigned: !ticket.assignee,
    started: started ? { name: started.name, statusIds: started.statusIds } : null,
    board: board.name,
    sprint: board.sprint?.name ?? '',
  }
}

// The facts as the lines the hub puts in the agent's prompt; the skills read
// them by these labels. A reviewer or tester (`readOnly`) never assigns or
// moves the ticket, so it gets no lines for that.
export const factLines = (f: HandoffFacts, readOnly = false): string[] => [
  `Ticket: ${f.key} (${f.provider})`,
  `Link: ${f.url}`,
  `Site: ${f.site}`,
  ...(readOnly
    ? []
    : [
        `Assign to: account ${f.assignee.id} (${f.assignee.name})`,
        `Unassigned: ${f.unassigned ? 'yes' : 'no'}`,
        f.started ? `Started column: ${f.started.name} (status ids ${f.started.statusIds.join(', ')})` : 'Started column: none found',
      ]),
  `Board: ${f.board}${f.sprint ? `, ${f.sprint}` : ''}`,
]
