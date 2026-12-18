import type { Past } from '../agents/history.ts'
import { ROLES } from '../agents/launch.ts'
import type { LinkedPr } from './approval-history.ts'
import { prRef } from '../core/pr-label.ts'
import type { AgentPr } from './monitors/agent-prs.ts'
import { parsePrUrl, sameUrl } from './monitors/rows.ts'
import type { Links } from './tickets/board.ts'

export type PastLinks = { prs: AgentPr[]; tickets: { key: string; url: string | null }[] }

export type PastLinksWorld = {
  openPrs: readonly AgentPr[]
  linked: readonly LinkedPr[]
  links: Readonly<Record<string, Links>>
  ticketUrl: (key: string) => string
}

function fromUrl({ url, title }: LinkedPr): AgentPr[] {
  const pr = parsePrUrl(url)
  return pr ? [{ ...pr, url, title, ref: prRef(pr.forge, pr.number) }] : []
}

function keptWith(p: Pick<Past, 'jobId'>, links: PastLinksWorld['links']): AgentPr[] {
  if (!p.jobId) return []
  return Object.values(links).flatMap(roles =>
    ROLES.flatMap(role => {
      const link = roles[role]
      return link?.jobId === p.jobId ? (link.prs ?? []).map(({ forge, host, repo, number, url, title, ref }) => ({ forge, host, repo, number, url, title, ref })) : []
    }),
  )
}

export function pastLinks(p: Pick<Past, 'jobId' | 'ticket'>, w: PastLinksWorld): PastLinks {
  const prs = new Map<string, AgentPr>()
  for (const pr of [...w.openPrs, ...keptWith(p, w.links), ...w.linked.flatMap(fromUrl)]) {
    const key = sameUrl(pr.url)
    const had = prs.get(key)
    if (!had || (!had.title && pr.title)) prs.set(key, pr)
  }
  const others = new Set(w.linked.map(l => l.ticket).filter(key => key && key !== p.ticket))
  const keys = [...(p.ticket ? [p.ticket] : []), ...[...others].sort()]
  return {
    prs: [...prs.values()].sort((a, b) => a.repo.localeCompare(b.repo) || a.number - b.number),
    tickets: keys.map(key => ({ key, url: w.ticketUrl(key) || null })),
  }
}
