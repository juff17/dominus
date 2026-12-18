export const PAGES = [
  { id: 'board', label: 'Board', group: 'AGENTS' },
  { id: 'session', label: 'Sessions', group: 'AGENTS' },
  { id: 'logs', label: 'Logs', group: 'WATCH' },
  { id: 'monitors', label: 'Monitors', group: 'WATCH' },
  { id: 'approvals', label: 'Approvals', group: 'WATCH' },
  { id: 'tickets', label: 'Tickets', group: 'WORK' },
  { id: 'todo', label: 'Todo', group: 'WORK' },
  { id: 'diagrams', label: 'Diagrams', group: 'WORK' },
  { id: 'automations', label: 'Automations', group: 'WORK' },
] as const

export type PageId = (typeof PAGES)[number]['id']
export const HOME: PageId = 'board'

export const pageOf = (id: unknown): PageId => PAGES.find(p => p.id === id)?.id ?? HOME
