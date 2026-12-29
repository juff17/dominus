export const PageId = { Hub: 'hub', Board: 'board', Session: 'session', Logs: 'logs', Monitors: 'monitors', Approvals: 'approvals', Tickets: 'tickets', Todo: 'todo', Diagrams: 'diagrams', Automations: 'automations' } as const
export type PageId = (typeof PageId)[keyof typeof PageId]

export const PAGES = [
  { id: PageId.Hub, label: 'Hub' },
  { id: PageId.Board, label: 'Board' },
  { id: PageId.Session, label: 'Sessions' },
  { id: PageId.Logs, label: 'Logs' },
  { id: PageId.Monitors, label: 'Monitors' },
  { id: PageId.Approvals, label: 'Approvals' },
  { id: PageId.Tickets, label: 'Tickets' },
  { id: PageId.Todo, label: 'Todo' },
  { id: PageId.Diagrams, label: 'Diagrams' },
  { id: PageId.Automations, label: 'Automations' },
] as const

export const HOME: PageId = PageId.Board

export const pageOf = (id: unknown): PageId => PAGES.find(p => p.id === id)?.id ?? HOME
