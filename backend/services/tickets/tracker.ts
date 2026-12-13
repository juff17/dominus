import { isRecord } from '../../core/json.ts'

export type Phase = 'todo' | 'doing' | 'done'

export type Column = { id: string; name: string; phase: Phase; statusIds: string[]; started: boolean }

export type Person = { id: string; name: string }

export type Ticket = {
  key: string
  title: string
  url: string
  column: string
  type: string
  priority?: string
  points?: number
  parent?: string
  assignee?: Person
  updated: string
}

export type Sprint = { id: string; name: string; ends?: string; starts?: string }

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

export function isBoard(v: unknown): v is Board {
  if (!isRecord(v) || typeof v.id !== 'string' || !Array.isArray(v.columns) || !Array.isArray(v.unassigned) || !Array.isArray(v.mine)) return false
  return v.columns.every(isColumn) && v.unassigned.every(isTicket) && v.mine.every(isTicket)
}

export type Why = 'missing' | 'auth' | 'limited' | 'failed'
export type Refusal = 'no-transition' | 'needs-fields'
export type Failure = { ok: false; why: Why; err: string; retryAfter?: number; status?: number; refused?: Refusal; fields?: string[] }
export type Result<T> = { ok: true; value: T } | Failure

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

export type TicketDetails = { description: string; components: string[]; labels: string[] }

export type Tracker = {
  id: string
  me(): Promise<Result<Person>>
  board(opts?: { fresh?: boolean; reconcile?: string[] }): Promise<Result<Board>>
  boards(name: string): Promise<Result<BoardChoice[]>>
  details(key: string): Promise<Result<TicketDetails>>
  move(key: string, statusIds: readonly string[]): Promise<Result<{ status: string }>>
}

export type FieldOption = { id: string; name: string }
export type FieldSpec = { id: string; name: string; required: boolean; multi: boolean; options: FieldOption[] }
export type IssueType = { id: string; name: string; fields: FieldSpec[] }
export type SprintChoice = { id: string; name: string; state: 'active' | 'future' }
export type TicketFields = { project: string; types: IssueType[]; sprints: SprintChoice[] }

export type NewTicket = {
  project: string
  type: string
  title: string
  body: string
  priority?: string
  components?: string[]
  labels?: string[]
  sprint?: string
  images: string[]
}

export type FiledTicket = { key: string; url: string; attached: number; warnings: string[] }

export type TicketWriter = {
  id: string
  fields(fresh?: boolean): Promise<Result<TicketFields>>
  file(t: NewTicket): Promise<Result<FiledTicket>>
}

export function startedColumn(columns: readonly Column[]): Column | undefined {
  let last = -1
  columns.forEach((c, i) => {
    if (c.phase === 'todo') last = i
  })
  const next = columns[last + 1]
  return next?.started ? next : undefined
}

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
