import { PAGES, PageId } from '../../../backend/settings/pages.ts'

const PopKind = { Agent: 'agent', Page: 'page' } as const
const PopTab = { Terminal: 'terminal', Shell: 'shell', Changes: 'changes', Diagrams: 'diagrams' } as const
type PopTab = (typeof PopTab)[keyof typeof PopTab]
type PopPage = Exclude<PageId, typeof PageId.Automations>
export type PopAddress = { kind: typeof PopKind.Agent; id: string; tab?: PopTab } | { kind: typeof PopKind.Page; page: PopPage }

const TABS: ReadonlySet<unknown> = new Set(Object.values(PopTab))
const POP_PAGES: ReadonlySet<unknown> = new Set(PAGES.map(p => p.id).filter(id => id !== PageId.Automations))
const ID = /^[\w.:%@+-]{1,200}$/

const isTab = (v: unknown): v is PopTab => TABS.has(v)
const isPage = (v: unknown): v is PopPage => POP_PAGES.has(v)

export function popAddress(raw: unknown): PopAddress | null {
  if (typeof raw !== 'object' || raw === null) return null
  const { kind, id, tab, page } = raw as Record<string, unknown>
  if (kind === PopKind.Page) return isPage(page) ? { kind, page } : null
  if (kind !== PopKind.Agent || typeof id !== 'string' || !ID.test(id)) return null
  if (tab === undefined) return { kind, id }
  return isTab(tab) ? { kind, id, tab } : null
}

export const popHash = (a: PopAddress): string => ['pop', a.kind, ...(a.kind === PopKind.Page ? [a.page] : [encodeURIComponent(a.id), ...(a.tab ? [a.tab] : [])])].join('/')
