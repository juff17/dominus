import type { Agent } from '../../agents/classify.ts'
import { readProposals } from '../../agents/proposals.ts'
import type { HostResult } from '../../clients/forge/prs.ts'
import type { Result } from '../../core/result.ts'
import type { Context } from '../../server/context.ts'
import { type Module, joined } from '../../server/module.ts'
import { type AgentPrs, type AgentPrsWorld, agentPrs } from './agent-work.ts'
import { type PrMonitor, attachedMonitors } from './attached.ts'
import { closePickRoutes, closesWhenMergedOf, openClosePicks } from './close-pick-routes.ts'
import { openMonitors } from './open.ts'
import type { Retrying } from './retry.ts'
import { monitorRoutes } from './routes.ts'

type MonitorNeeds = Pick<AgentPrsWorld, 'openedBy' | 'reviewedBy'> & {
  retrying: Retrying
  close: (a: Agent, o?: { whileBusy: boolean; isAsked: boolean }) => Promise<Result>
}

export type MonitorsModule = Module & {
  prs: AgentPrs
  hosts: () => readonly HostResult[]
  clones: () => ReadonlyMap<string, string>
  monitorsNow: () => (url: string) => PrMonitor[]
  closesWhenMerged: (a: Agent) => boolean | null
}

export function openMonitorsModule(ctx: Context, { openedBy, reviewedBy, retrying, close }: MonitorNeeds): MonitorsModule {
  const hosts = () => monitors.data.hosts
  const prs = agentPrs({ hosts, openedBy, reviewedBy, proposals: readProposals })
  const picks = openClosePicks(ctx)
  const closesWhenMerged = closesWhenMergedOf(picks, hosts)
  const { monitors, ...own } = openMonitors(ctx, { prs, picks, close: a => close(a) })
  return {
    ...joined(own, monitorRoutes(ctx, monitors, { retrying, closeSession: a => close(a, { whileBusy: true, isAsked: true }) }), closePickRoutes(ctx, picks, closesWhenMerged)),
    prs,
    hosts,
    clones: () => monitors.data.checkouts,
    monitorsNow: () => {
      const running = monitors.running()
      return url => attachedMonitors(running, url)
    },
    closesWhenMerged,
  }
}
