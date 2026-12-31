import type { Job as BgJob } from '../agents/stopped.ts'
import type { Agent, Last } from '../agents/classify.ts'
import type { History } from '../agents/history.ts'
import { readProposals } from '../agents/proposals.ts'
import type { Logger } from '../core/log.ts'
import type { PrsOf } from '../clients/forge/agent-prs.ts'
import type { Result } from '../core/result.ts'
import { type Module, joined } from '../server/module.ts'
import type { CarryOn } from '../services/carry-on.ts'
import { type AgentPrs, agentPrs } from '../services/monitors/agent-work.ts'
import type { Engine } from '../services/approvals/engine.ts'
import { type SnapshotLinks, buildSnapshot } from '../services/snapshot.ts'
import type { Tokens } from '../server/auth.ts'
import { agentRoutes, openAgentServices } from './agents.ts'
import { approvalHistoryRoutes } from '../services/approvals/history-routes.ts'
import { openAutomations } from '../services/automations/module.ts'
import { openCarryOn } from './carry-on.ts'
import { changeRoutes } from '../services/approvals/diffs/change-routes.ts'
import { closePickRoutes, closesWhenMergedOf, openClosePicks } from './close-picks.ts'
import { type Hub, createHub } from './context.ts'
import { flagRoutes } from '../services/approvals/diffs/flag-routes.ts'
import { historyRoutes, openHistory, reopenWorld } from './history.ts'
import type { McpAccess } from './mcp-sessions.ts'
import { monitorRoutes, openMonitors } from './monitors.ts'
import { ownRoutes } from './own-routes.ts'
import { type Approvals, openApprovals, proposalRoutes } from '../services/approvals/routes.ts'
import { type OpenSessionLinks, openSessionLinks } from './session-links.ts'
import { openSettings } from '../services/settings/module.ts'
import { openLogsModule } from '../services/logs/module.ts'
import { type TicketsModule, openTicketsModule } from '../services/tickets/module.ts'
import { Where, reopen, reopenRefusal } from '../services/history.ts'
import { attachedMonitors } from '../services/monitors/attached.ts'
import { openWorkspace } from '../services/workspace/module.ts'
import { recordUsage } from './usage.ts'

type Outside = {
  log: Logger
  tokens: Tokens
  mcp: McpAccess
  bgJobs: () => readonly BgJob[] | null
  lastSaid: (a: Agent) => Last | null
}

export type Connected = {
  hub: Hub
  module: Module
  engine: Engine
  carryOn: CarryOn
  past: History
  syncDiagrams: () => void
  sweepImages: () => void
}

export function connect({ log, tokens, mcp, bgJobs, lastSaid }: Outside): Connected {
  const links: SnapshotLinks = {
    prsOf: a => prs.prsOf(a),
    listedPrsOf: a => prs.listedPrsOf(a),
    prOf: url => prs.prOf(url),
    openersOf: url => approvals.history.openersOf(url),
    ticketsOf: () => tickets.ofAgents(),
    linksOf: id => sessionLinks.ofAgent(id),
    closesOf: a => closesWhenMerged(a),
  }
  const hub = createHub({ log, modules: () => modules, snapshot: seen => buildSnapshot({ ...seen, proposals: readProposals() }, links) })

  const hosts = () => monitored.monitors.data.hosts
  const openedBy: Approvals['history']['openedBy'] = session => approvals.history.openedBy(session)
  const prs: AgentPrs = agentPrs({ hosts, openedBy, reviewedBy: a => tickets.reviewedBy(a), proposals: readProposals })
  const prsOf: PrsOf = prs.prsOf
  const agents = openAgentServices(hub, (req, session) => approvals.engine.propose(req, { session, pane: '', tmux: '' }))
  const close = (a: Agent): Promise<Result> => agents.close(a, '')
  const picks = openClosePicks(hub)
  const closesWhenMerged = closesWhenMergedOf(picks, hosts)

  const monitored = openMonitors(hub, { prs, picks, close })
  const approvals: Approvals = openApprovals(hub, prsOf)
  const past = openHistory(hub)
  const carrying = openCarryOn(hub, bgJobs)
  const logging = openLogsModule(hub, { agents, isCut: carrying.carryOn.isWaiting })
  const workspace = openWorkspace(hub, { past, noteDismissed: logging.noteDismissed })
  const sessionLinks: OpenSessionLinks & Partial<Module> = openSessionLinks(hub, { approved: approvals.history, links: () => tickets.links(), hosts, prsOf, snapshot: () => hub.snapshot({ revs: false }) })
  const reopening = { ...reopenWorld(hub), onReopen: sessionLinks.carry }
  const tickets: TicketsModule = openTicketsModule(hub, {
    hosts,
    monitorsNow: () => {
      const running = monitored.monitors.running()
      return url => attachedMonitors(running, url)
    },
    past,
    openedBy,
    reopenRefused: p => reopenRefusal(p, Where.Same),
    reopen: p => reopen(reopening, p, Where.Same),
    closeWriter: close,
  })

  const modules: readonly Module[] = [
    joined(ownRoutes(hub, tokens, mcp)),
    joined(agentRoutes(hub, agents, lastSaid), closePickRoutes(hub, picks, closesWhenMerged), changeRoutes(hub), flagRoutes(hub)),
    joined(proposalRoutes(hub, approvals, prsOf), approvalHistoryRoutes(approvals.history)),
    joined(monitored, monitorRoutes(hub, monitored.monitors, { retrying: approvals.engine, closeSession: a => agents.close(a, '', { whileBusy: true, isAsked: true }) })),
    tickets,
    openSettings(hub, hosts),
    workspace,
    openAutomations(hub, { hosts, clones: () => monitored.monitors.data.checkouts, board: tickets.board }),
    logging,
    joined(carrying, sessionLinks, recordUsage(hub), historyRoutes(hub, past, { of: sessionLinks.of, version: sessionLinks.version, ticketUrl: tickets.url }, reopening)),
  ]
  approvals.engine.settleCutOff()
  return { hub, module: joined(...modules), engine: approvals.engine, carryOn: carrying.carryOn, past, syncDiagrams: workspace.syncDiagrams, sweepImages: workspace.sweepImages }
}
