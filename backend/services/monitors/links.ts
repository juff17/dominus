import type { Agent } from '../../agents/classify.ts'
import { watches } from '../../agents/board.ts'
import { isIdOf } from '../../agents/owner.ts'
import { monitorUrl, promptPrUrl } from './rows.ts'
import { sameUrl } from '../../core/pr-label.ts'

type Linked = Pick<Agent, 'id' | 'formerIds' | 'title' | 'cwd' | 'branch' | 'since' | 'prompt' | 'monitors' | 'state' | 'watcher' | 'draftWriter' | 'stopped'>
type UrlsOf = (a: Linked) => readonly { url: string }[]

export function watchedUrls(a: Pick<Agent, 'prompt' | 'monitors'>): Set<string> {
  const urls = a.monitors.map(m => monitorUrl({ ...m, agent: a }))
  return new Set([promptPrUrl(a.prompt), ...urls].filter(Boolean).map(sameUrl))
}

export function authorOf<A extends Linked>(url: string, agents: readonly A[], urlsOf: UrlsOf, openedBy = ''): A | null {
  const want = sameUrl(url)
  const wrote = agents.filter(a => !watches(a) && (isIdOf(a, openedBy) || urlsOf(a).some(p => sameUrl(p.url) === want)))
  return wrote.sort((x, y) => Number(Boolean(x.stopped)) - Number(Boolean(y.stopped)) || x.since - y.since)[0] ?? null
}

export function authorLine(a: Pick<Agent, 'id' | 'title'>, transcript: string | null): string {
  const where = transcript ? `, transcript ${transcript}` : ''
  return `Opened by: session "${a.title}" (${a.id})${where}.`
}
