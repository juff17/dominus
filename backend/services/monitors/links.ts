import type { Agent, MonitorState } from '../../agents/classify.ts'
import { monitorsOf, watches } from '../../agents/board.ts'
import { monitorUrl, promptPrUrl, sameUrl } from './rows.ts'

type Linked = Pick<Agent, 'id' | 'title' | 'cwd' | 'branch' | 'since' | 'prompt' | 'monitors' | 'state' | 'watcher' | 'draftWriter' | 'stopped'>
export type UrlsOf = (a: Linked) => readonly { url: string }[]

export type Author = { id: string; title: string }
export type Watcher = { key: string; description: string; state: MonitorState; agentId: string; agentTitle: string }

export function watchedUrls(a: Pick<Agent, 'prompt' | 'monitors'>): Set<string> {
  const urls = a.monitors.map(m => monitorUrl({ ...m, agent: a }))
  return new Set([promptPrUrl(a.prompt), ...urls].filter(Boolean).map(sameUrl))
}

export function authorOf<A extends Linked>(url: string, agents: readonly A[], urlsOf: UrlsOf, not = ''): A | null {
  const want = sameUrl(url)
  const wrote = agents.filter(a => a.id !== not && !watches(a) && urlsOf(a).some(p => sameUrl(p.url) === want))
  return wrote.sort((x, y) => Number(Boolean(x.stopped)) - Number(Boolean(y.stopped)) || x.since - y.since)[0] ?? null
}

export function watchersOf(a: Linked, agents: readonly Linked[], urlsOf: UrlsOf): Watcher[] {
  const mine = new Set(urlsOf(a).map(p => sameUrl(p.url)))
  if (!mine.size) return []
  return monitorsOf(agents.filter(b => b.id !== a.id))
    .filter(m => mine.has(sameUrl(monitorUrl(m))))
    .map(m => ({ key: m.key, description: m.description, state: m.state, agentId: m.agent.id, agentTitle: m.agent.title }))
}

export function openedByOf(a: Linked, agents: readonly Linked[], urlsOf: UrlsOf): Author | null {
  if (!watches(a)) return null
  for (const url of watchedUrls(a)) {
    const by = authorOf(url, agents, urlsOf, a.id)
    if (by) return { id: by.id, title: by.title }
  }
  return null
}

export function authorLine(a: Pick<Agent, 'id' | 'title'>, transcript: string | null): string {
  const where = transcript ? `, transcript ${transcript}` : ''
  return `Opened by: session "${a.title}" (${a.id})${where}.`
}
