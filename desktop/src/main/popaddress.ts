import { decodePart, parseJson } from '../../../backend/core/parse.ts'
import { PAGES, PageId } from '../../../backend/settings/pages.ts'

export const PopKind = { Agent: 'agent', Page: 'page' } as const
export const PopTab = { Chat: 'chat', Terminal: 'terminal', Shell: 'shell', Changes: 'changes', Diagrams: 'diagrams' } as const
export type PopTab = (typeof PopTab)[keyof typeof PopTab]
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

const decoded = (text: string): string => {
  const part = decodePart(text)
  return part.ok ? part.value : ''
}

export function popOfHash(hash: string): PopAddress | null {
  const [pop, kind, what = '', tab] = hash.replace(/^#/, '').split('/')
  if (pop !== 'pop') return null
  return popAddress(kind === PopKind.Page ? { kind, page: what } : { kind, id: decoded(what), ...(tab === undefined ? {} : { tab }) })
}

export type MainRoute = { screen: PageId | 'settings'; agentId?: string; tab?: string; id?: string; isPast?: boolean }
const SCREENS: ReadonlySet<unknown> = new Set([...PAGES.map(p => p.id), 'settings'])
const isScreen = (v: unknown): v is MainRoute['screen'] => SCREENS.has(v)
const MOST_CHARS = 1000

export function mainRoute(raw: unknown): MainRoute | null {
  if (typeof raw !== 'object' || raw === null) return null
  const r = raw as Record<string, unknown>
  if (!isScreen(r.screen)) return null
  const part = (key: 'agentId' | 'tab' | 'id') => {
    const v = r[key]
    return typeof v === 'string' && v.length <= MOST_CHARS ? { [key]: v } : {}
  }
  return { screen: r.screen, ...part('agentId'), ...part('tab'), ...part('id'), ...(r.isPast === true ? { isPast: true } : {}) }
}

export const routeHash = (r: MainRoute): string => `go/${encodeURIComponent(JSON.stringify(r))}`
export function routeOfHash(hash: string): MainRoute | null {
  const text = hash.replace(/^#/, '')
  if (!text.startsWith('go/')) return null
  const route = parseJson(decoded(text.slice(3)))
  return route.ok ? mainRoute(route.value) : null
}
