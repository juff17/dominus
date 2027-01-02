import type { Agent, Last } from '../../agents/classify.ts'
import type { AgentServices } from '../../agents/control.ts'
import type { History, Past } from '../../agents/history.ts'
import type { Job as BgJob } from '../../agents/stopped.ts'
import type { Result } from '../../core/result.ts'
import type { Context } from '../../server/context.ts'
import { type Module, joined } from '../../server/module.ts'
import type { CarryOn } from './carry-on.ts'
import { historyRoutes, openHistory, reopenWorld } from './history-routes.ts'
import { type ReopenRefusal, Where, reopen, reopenRefusal } from './history.ts'
import { openCarryOn } from './open-carry-on.ts'
import { type SessionLinkNeeds, openSessionLinks } from './open-session-links.ts'
import { type Propose, openAgentServices, removalJob } from './open.ts'
import { recordUsage } from './record-usage.ts'
import { agentRoutes } from './routes.ts'
import type { SessionLinks } from './session-links.ts'

export type AgentNeeds = SessionLinkNeeds & {
  propose: Propose
  bgJobs: () => readonly BgJob[] | null
  lastSaid: (a: Agent) => Last | null
  ticketUrl: (key: string) => string
}

export type AgentsModule = Module & {
  control: AgentServices
  past: History
  carryOn: CarryOn
  linksOf: (a: Pick<Agent, 'id' | 'formerIds'>) => SessionLinks
  reopenRefused: (p: Past) => ReopenRefusal | null
  reopen: (p: Past) => Promise<Result<{ jobId: string }>>
}

export function openAgentsModule(ctx: Context, needs: AgentNeeds): AgentsModule {
  const control = openAgentServices(ctx, needs.propose)
  const past = openHistory(ctx)
  const { carryOn, ...carrying } = openCarryOn(ctx, needs.bgJobs)
  const links = openSessionLinks(ctx, needs)
  const reopening = { ...reopenWorld(ctx, past), onReopen: links.carry }
  return {
    ...joined(agentRoutes(ctx, control, past, needs.lastSaid), carrying, links, recordUsage(ctx), { jobs: [removalJob(ctx)] }, historyRoutes(ctx, past, { of: links.of, version: links.version, ticketUrl: needs.ticketUrl }, reopening)),
    control,
    past,
    carryOn,
    linksOf: links.ofAgent,
    reopenRefused: p => reopenRefusal(p, Where.Same),
    reopen: p => reopen(reopening, p, Where.Same),
  }
}
