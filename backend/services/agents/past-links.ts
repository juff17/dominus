import type { Past } from '../../agents/history.ts'
import { ROLES } from '../../agents/launch.ts'
import { sameUrl } from '../../core/pr-label.ts'
import type { AgentPr } from '../../clients/forge/agent-prs.ts'
import { type KeptMonitor, type SessionLinks, mergedLinks, pastMonitors, withApproved } from './session-links.ts'
import type { LinkedPr } from '../../clients/forge/opened.ts'
import type { Links } from '../tickets/public.ts'
import { FamilyState, type KeptPr, Part } from '../monitors/public.ts'

type PastPr = AgentPr & { state: FamilyState }
export type PastLinks = { prs: PastPr[]; tickets: { key: string; url: string | null }[]; monitors: KeptMonitor[] }

type PastLinksWorld = {
  kept: SessionLinks
  openPrsOf: (urls: readonly string[]) => readonly AgentPr[]
  linked: readonly LinkedPr[]
  links: Readonly<Record<string, Links>>
}

function markedWith(p: Pick<Past, 'jobId'>, links: PastLinksWorld['links']): KeptPr[] {
  if (!p.jobId) return []
  return Object.values(links).flatMap(roles =>
    ROLES.flatMap(role => {
      const link = roles[role]
      return link?.jobId === p.jobId ? (link.prs ?? []).map(({ at: _, ...pr }) => ({ ...pr, part: Part.Author })) : []
    }),
  )
}

export function sessionLinksOf(p: Pick<Past, 'jobId' | 'ticket'>, w: PastLinksWorld): SessionLinks {
  const known = mergedLinks(withApproved(w.kept, w.linked), { prs: markedWith(p, w.links) })
  const partOf = new Map(known.prs.map(k => [sameUrl(k.url), k.part]))
  const open = w.openPrsOf(known.prs.map(k => k.url)).map((pr): KeptPr => ({ ...pr, part: partOf.get(sameUrl(pr.url)) ?? Part.Author, state: FamilyState.Open }))
  const settled = known.prs.map(k => (k.state === FamilyState.Open ? { ...k, state: FamilyState.Unknown } : k))
  const all = mergedLinks({ ...known, prs: settled }, { prs: open })
  const others = all.tickets.filter(key => key !== p.ticket).sort()
  return { ...all, tickets: [...(p.ticket ? [p.ticket] : []), ...others] }
}

export function pastLinks(all: SessionLinks, ticketUrl: (key: string) => string): PastLinks {
  return {
    prs: all.prs.map(({ part: _, ...pr }) => pr).sort((a, b) => a.repo.localeCompare(b.repo) || a.number - b.number),
    tickets: all.tickets.map(key => ({ key, url: ticketUrl(key) || null })),
    monitors: pastMonitors(all, null),
  }
}
