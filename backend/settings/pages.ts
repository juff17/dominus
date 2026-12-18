export const PageId = { Hub: 'hub', Board: 'board', Session: 'session', Logs: 'logs', Monitors: 'monitors', Approvals: 'approvals', Tickets: 'tickets', Todo: 'todo', Diagrams: 'diagrams', Automations: 'automations' } as const
export type PageId = (typeof PageId)[keyof typeof PageId]

export const PAGES = [
  { id: PageId.Hub, label: 'Hub', group: 'AGENTS' },
  { id: PageId.Board, label: 'Board', group: 'AGENTS' },
  { id: PageId.Session, label: 'Sessions', group: 'AGENTS' },
  { id: PageId.Logs, label: 'Logs', group: 'WATCH' },
  { id: PageId.Monitors, label: 'Monitors', group: 'WATCH' },
  { id: PageId.Approvals, label: 'Approvals', group: 'WATCH' },
  { id: PageId.Tickets, label: 'Tickets', group: 'WORK' },
  { id: PageId.Todo, label: 'Todo', group: 'WORK' },
  { id: PageId.Diagrams, label: 'Diagrams', group: 'WORK' },
  { id: PageId.Automations, label: 'Automations', group: 'WORK' },
] as const

export const HOME: PageId = PageId.Board

export const pageOf = (id: unknown): PageId => PAGES.find(p => p.id === id)?.id ?? HOME
