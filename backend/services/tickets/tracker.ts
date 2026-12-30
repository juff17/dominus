import { isRecord } from '../../core/json.ts'
import type { FieldKind } from './field-kind.ts'
import type { TicketField } from './ticket-field.ts'

export const Phase = { Todo: 'todo', Doing: 'doing', Done: 'done' } as const
export type Phase = (typeof Phase)[keyof typeof Phase]

export type Column = { id: string; name: string; phase: Phase; statusIds: string[]; started: boolean }

export type Person = { id: string; name: string }

export type Ticket = {
  key: string
  title: string
  url: string
  column: string
  type: string
  typeIcon?: string
  priority?: string
  priorityIcon?: string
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
  pointsField?: string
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

export const Why = { Missing: 'missing', Auth: 'auth', Limited: 'limited', Failed: 'failed' } as const
export type Why = (typeof Why)[keyof typeof Why]
export const Refusal = { NoTransition: 'no-transition', NeedsFields: 'needs-fields' } as const
export type Refusal = (typeof Refusal)[keyof typeof Refusal]
export type Failure = { ok: false; why: Why; err: string; retryAfter?: number; status?: number; refused?: Refusal; fields?: string[]; isUnsure?: true }
export type Result<T> = { ok: true; value: T } | Failure

export type HandoffFacts = {
  provider: string
  key: string
  url: string
  site: string
  status: string
  board: string
  sprint: string
}

export type TicketDetails = { description: string; components: string[]; labels: string[] }

export type TicketLink = { how: string; key: string; type: string; typeIcon?: string; title: string; url: string; status: string; isDone: boolean }
export type TicketComment = { id: string; by: string; at: number; body: string }
export type TicketText = TicketDetails & { reporter: string; fields: TicketField[]; links: TicketLink[]; comments: TicketComment[] | null; commentCount: number }

export type Standing = { statusId: string; assignee?: Person }

export type Tracker = {
  id: string
  me(): Promise<Result<Person>>
  board(opts?: { fresh?: boolean; reconcile?: string[] }): Promise<Result<Board>>
  boards(name: string): Promise<Result<BoardChoice[]>>
  details(key: string): Promise<Result<TicketDetails>>
  text(key: string): Promise<Result<TicketText>>
  standing(key: string): Promise<Result<Standing>>
  move(key: string, statusIds: readonly string[]): Promise<Result<{ status: string }>>
  assign(key: string, accountId: string): Promise<Result<null>>
}

type FieldOption = { id: string; name: string }
export type FieldSpec = { id: string; name: string; required: boolean; multi: boolean; options: FieldOption[]; kind?: FieldKind; isExtra?: boolean }
export type IssueType = { id: string; name: string; fields: FieldSpec[]; sprint?: { id: string; required: boolean } }
export const SprintState = { Active: 'active', Future: 'future' } as const
export type SprintState = (typeof SprintState)[keyof typeof SprintState]
export type SprintChoice = { id: string; name: string; state: SprintState }
export type TeamChoice = { id: string; name: string }
export type TicketFields = { project: string; types: IssueType[]; sprints: SprintChoice[]; teams: TeamChoice[]; defaults: Record<string, string>; teamsErr?: string }

export type NewTicket = {
  project: string
  type: string
  title: string
  body: string
  priority?: string
  components?: string[]
  labels?: string[]
  sprint?: string
  sprintField?: string
  custom?: Record<string, unknown>
  people?: { id: string; name: string; who: string; multi: boolean }[]
  images: string[]
}

export type FiledTicket = { key: string; url: string; attached: number; warnings: string[]; isOffSprint?: true }

export type TicketWriter = {
  id: string
  fields(fresh?: boolean): Promise<Result<TicketFields>>
  file(t: NewTicket): Promise<Result<FiledTicket>>
}

export function startedColumn(columns: readonly Column[]): Column | undefined {
  let last = -1
  columns.forEach((c, i) => {
    if (c.phase === Phase.Todo) last = i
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

export function handoffFacts(provider: string, site: string, ticket: Ticket, board: Board): HandoffFacts {
  return {
    provider,
    key: ticket.key,
    url: ticket.url,
    site,
    status: board.columns.find(c => c.id === ticket.column)?.name ?? '',
    board: board.name,
    sprint: board.sprint?.name ?? '',
  }
}

const oneLine = (line: string): string => line.replace(/[\p{Cc}\u2028\u2029]+/gu, ' ')

export const factLines = (f: HandoffFacts): string[] =>
  [
    `Ticket: ${f.key} (${f.provider})`,
    `Link: ${f.url}`,
    `Site: ${f.site}`,
    ...(f.status ? [`Status: ${f.status}`] : []),
    `Board: ${f.board}${f.sprint ? `, ${f.sprint}` : ''}`,
  ].map(oneLine)
