import type { Agent } from '../../agents/classify.ts'
import type { Board } from '../../clients/jira/tracker.ts'
import type { Context } from '../../server/context.ts'
import { type Module, joined } from '../../server/module.ts'
import type { Links } from './board.ts'
import { draftRoutes } from './draft-routes.ts'
import { openDrafts } from './open-drafts.ts'
import { type TicketNeeds, followTicketPrs, openTickets } from './open.ts'
import { ticketRoutes } from './routes.ts'

export type TicketsModule = Module & {
  board: () => Board | null
  links: () => Readonly<Record<string, Links>>
  ofAgents: () => Record<string, string[]>
  reviewedBy: (a: Agent) => readonly string[]
  url: (key: string) => string
  site: () => string
}

export function openTicketsModule(ctx: Context, needs: TicketNeeds): TicketsModule {
  const tickets = openTickets(ctx, needs.openedBy)
  const { drafts, ...drafting } = openDrafts(ctx, tickets, needs.closeWriter)
  const { ofAgents, reviewedBy, url } = tickets
  return {
    ...joined(drafting, draftRoutes(ctx, drafts), followTicketPrs(ctx, tickets, needs), ticketRoutes(ctx, tickets, needs)),
    board: () => tickets.m.board,
    links: () => tickets.m.links,
    ofAgents,
    reviewedBy,
    url,
    site: tickets.svc.site,
  }
}
