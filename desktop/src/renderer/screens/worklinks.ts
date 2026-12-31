import { prRef, refWord } from '../../../../backend/core/pr-label.ts'
import { D, First, opened } from '../api.ts'
import type { Tickets } from '../../../../backend/services/tickets/api.ts'
import { useGotFirst, useGotLast } from '../endpoints.ts'
import { ICON } from '../icons.tsx'
import type { MoreAction } from './moreactions.tsx'

export type TicketOf = Tickets['opened'][string][number]

export const openLink = (url: string) => void D().open.url(url).then(opened)

const MIDDLE = 1
export const linkClicks = (url: string) => {
  const open = (e: MouseEvent) => {
    e.preventDefault()
    openLink(url)
  }
  return { onClick: open, onAuxClick: (e: MouseEvent) => e.button === MIDDLE && open(e) }
}

export const sessionLink = (title: string, onClick: () => void, disabled = false): MoreAction => ({ label: 'Go to session', short: 'Go to session', sub: title, icon: ICON.session, disabled, onClick })

export const webLink = (name: string, ref: string, icon: string, url: string): MoreAction => ({ label: `${name} ${ref}`.trim(), short: name, isExternal: true, icon, onClick: () => openLink(url) })

export const prLink = (ref: string, url: string): MoreAction => webLink(refWord(ref), ref, ICON.pr, url)

export const urlRef = (url: string): string => {
  const pr = /\/(merge_requests|pull)\/(\d+)/.exec(url)
  return pr ? prRef(pr[1] === 'pull' ? 'gh' : 'gl', pr[2]) : ''
}

export const ticketLinks = (tickets: readonly TicketOf[]): MoreAction[] => tickets.flatMap(({ key, url }) => (url ? [webLink('Jira', key, ICON.tickets, url)] : []))

type LinkedPr = { url?: string; forge?: string; number?: string | number; ref?: string; isPipeline?: boolean }

export function proposalLinks(pr: LinkedPr | null): MoreAction[] {
  if (!pr?.url) return []
  if (pr.forge === 'jira') return ticketLinks([{ key: String(pr.number ?? ''), url: pr.url }])
  const ref = /^[#!]/.test(pr.ref ?? '') ? (pr.ref ?? '') : ''
  return [pr.isPipeline ? webLink('Pipeline', ref, ICON.monitors, pr.url) : prLink(ref, pr.url)]
}

export function useTicketOf(): (key: string) => TicketOf[] {
  const site = useGotLast('GET /v1/jira').data?.site.replace(/\/+$/, '')
  return key => (key && site ? [{ key, url: `${site}/browse/${encodeURIComponent(key)}` }] : [])
}

export function useTicketsOf(agentId: string | undefined): TicketOf[] {
  const view = useGotFirst(First.Last, agentId, 'GET /v1/tickets')
  if (!agentId) return []
  const started = view.data?.sessions?.[agentId]
  return [...(started ? [started] : []), ...(view.data?.opened?.[agentId] ?? [])]
}
