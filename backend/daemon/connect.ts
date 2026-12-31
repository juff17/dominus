import type { Job as BgJob } from '../agents/stopped.ts'
import type { Agent, Last } from '../agents/classify.ts'
import type { History } from '../agents/history.ts'
import { readProposals } from '../agents/proposals.ts'
import type { Logger } from '../core/log.ts'
import { type Module, joined } from '../server/module.ts'
import type { CarryOn } from '../services/agents/carry-on.ts'
import { type SnapshotLinks, buildSnapshot } from '../services/snapshot.ts'
import type { Tokens } from '../server/auth.ts'
import { agentRoutes, openAgentServices } from '../services/agents/routes.ts'
import { openAutomations } from '../services/automations/module.ts'
import { openCarryOn } from '../services/agents/open-carry-on.ts'
import { type Hub, createHub } from './context.ts'
import { historyRoutes, openHistory, reopenWorld } from '../services/agents/history-routes.ts'
import type { McpAccess } from './mcp-sessions.ts'
import { ownRoutes } from './own-routes.ts'
import { type OpenSessionLinks, openSessionLinks } from '../services/agents/open-session-links.ts'
import { openSettings } from '../services/settings/module.ts'
import { openLogsModule } from '../services/logs/module.ts'
import { type TicketsModule, openTicketsModule } from '../services/tickets/module.ts'
import { Where, reopen, reopenRefusal } from '../services/agents/history.ts'
import { type ApprovalsModule, openApprovalsModule } from '../services/approvals/module.ts'
import { agentsIn } from '../services/agents/close-cleanup.ts'
import { type MonitorsModule, openMonitorsModule } from '../services/monitors/module.ts'
import { openWorkspace } from '../services/workspace/module.ts'
import { recordUsage } from '../services/agents/record-usage.ts'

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
  engine: ApprovalsModule['engine']
  carryOn: CarryOn
  past: History
  syncDiagrams: () => void
  sweepImages: () => void
}

export function connect({ log, tokens, mcp, bgJobs, lastSaid }: Outside): Connected {
  const links: SnapshotLinks = {
    prsOf: a => monitors.prs.prsOf(a),
    listedPrsOf: a => monitors.prs.listedPrsOf(a),
    prOf: url => monitors.prs.prOf(url),
    openersOf: url => approvals.history.openersOf(url),
    ticketsOf: () => tickets.ofAgents(),
    linksOf: id => sessionLinks.ofAgent(id),
    closesOf: a => monitors.closesWhenMerged(a),
  }
  const hub = createHub({ log, modules: () => modules, snapshot: seen => buildSnapshot({ ...seen, proposals: readProposals() }, links) })

  const openedBy: ApprovalsModule['history']['openedBy'] = session => approvals.history.openedBy(session)
  const agents = openAgentServices(hub, (req, session) => approvals.engine.propose(req, { session, pane: '', tmux: '' }))
  const monitors: MonitorsModule = openMonitorsModule(hub, {
    openedBy,
    reviewedBy: a => tickets.reviewedBy(a),
    retrying: { propose: (...asked) => approvals.engine.propose(...asked), dismiss: id => approvals.engine.dismiss(id) },
    close: (a, o) => agents.close(a, '', o),
  })
  const { hosts, prs: { prsOf } } = monitors
  const approvals: ApprovalsModule = openApprovalsModule(hub, { prsOf, usersOf: path => (hub.state()?.isListed ? agentsIn(path, hub.agents()) : null) })
  const past = openHistory(hub)
  const carrying = openCarryOn(hub, bgJobs)
  const logging = openLogsModule(hub, { agents, isCut: carrying.carryOn.isWaiting })
  const workspace = openWorkspace(hub, { past, noteDismissed: logging.noteDismissed })
  const sessionLinks: OpenSessionLinks & Partial<Module> = openSessionLinks(hub, { approved: approvals.history, links: () => tickets.links(), hosts, prsOf, snapshot: () => hub.snapshot({ revs: false }) })
  const reopening = { ...reopenWorld(hub), onReopen: sessionLinks.carry }
  const tickets: TicketsModule = openTicketsModule(hub, {
    hosts,
    monitorsNow: monitors.monitorsNow,
    past,
    openedBy,
    reopenRefused: p => reopenRefusal(p, Where.Same),
    reopen: p => reopen(reopening, p, Where.Same),
    closeWriter: a => agents.close(a, ''),
  })

  const modules: readonly Module[] = [
    joined(ownRoutes(hub, tokens, mcp)),
    joined(agentRoutes(hub, agents, lastSaid)),
    approvals,
    monitors,
    tickets,
    openSettings(hub, hosts),
    workspace,
    openAutomations(hub, { hosts, clones: monitors.clones, board: tickets.board }),
    logging,
    joined(carrying, sessionLinks, recordUsage(hub), historyRoutes(hub, past, { of: sessionLinks.of, version: sessionLinks.version, ticketUrl: tickets.url }, reopening)),
  ]
  approvals.engine.settleCutOff()
  return { hub, module: joined(...modules), engine: approvals.engine, carryOn: carrying.carryOn, past, syncDiagrams: workspace.syncDiagrams, sweepImages: workspace.sweepImages }
}
