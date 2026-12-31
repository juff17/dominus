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
import type { Engine } from '../services/proposals/engine.ts'
import { type SnapshotLinks, buildSnapshot } from '../services/snapshot.ts'
import type { Tokens } from '../server/auth.ts'
import { agentRoutes, openAgentServices } from './agents.ts'
import { approvalHistoryRoutes } from './approval-history.ts'
import { automationRoutes } from './automations.ts'
import { openCarryOn } from './carry-on.ts'
import { changeRoutes } from './changes.ts'
import { closePickRoutes, closesWhenMergedOf, openClosePicks } from './close-picks.ts'
import { type Hub, createHub } from './context.ts'
import { diagramRoutes, openDiagrams } from '../services/workspace/diagrams/routes.ts'
import { dictationRoutes } from '../services/workspace/dictation/routes.ts'
import { draftRoutes, openDrafts } from './drafts.ts'
import { environmentRoutes, sweepTestRuns } from './environments.ts'
import { flagRoutes } from './flags.ts'
import { historyRoutes, openHistory, reopenWorld } from './history.ts'
import { hubRoutes } from '../services/workspace/hub/routes.ts'
import { loginRoutes, openLogins } from './logins.ts'
import { logRoutes, openLogs } from './logs.ts'
import type { McpAccess } from './mcp-sessions.ts'
import { mediaRoutes } from '../services/workspace/images.ts'
import { monitorRoutes, openMonitors } from './monitors.ts'
import { noteRoutes } from '../services/workspace/notes-routes.ts'
import { ownRoutes } from './own-routes.ts'
import { type Approvals, openApprovals, proposalRoutes } from './proposals.ts'
import { type OpenSessionLinks, openSessionLinks } from './session-links.ts'
import { settingsRoutes } from './settings.ts'
import { type Tickets, followTicketPrs, openTickets, ticketRoutes } from './tickets.ts'
import { todoRoutes } from '../services/workspace/todos/routes.ts'
import { recordUsage } from './usage.ts'
import { watcherRoutes } from './watchers.ts'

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
  const tickets: Tickets = openTickets(hub, openedBy)
  const trail = { hosts, running: () => monitored.monitors.running(), past, openedBy }
  const drafting = openDrafts(hub, tickets, close)
  const diagrams = openDiagrams(hub, past)
  const carrying = openCarryOn(hub, bgJobs)
  const logging = openLogs(hub, agents, carrying.carryOn.isWaiting)
  const sessionLinks: OpenSessionLinks & Partial<Module> = openSessionLinks(hub, { approved: approvals.history, links: () => tickets.m.links, hosts, prsOf, snapshot: () => hub.snapshot({ revs: false }) })
  const reopening = { ...reopenWorld(hub), onReopen: sessionLinks.carry }

  const modules: readonly Module[] = [
    joined(ownRoutes(hub, tokens, mcp)),
    joined(agentRoutes(hub, agents, lastSaid), closePickRoutes(hub, picks, closesWhenMerged), changeRoutes(hub), flagRoutes(hub)),
    joined(proposalRoutes(hub, approvals, prsOf), approvalHistoryRoutes(approvals.history)),
    joined(monitored, monitorRoutes(hub, monitored.monitors, { retrying: approvals.engine, closeSession: a => agents.close(a, '', { whileBusy: true, isAsked: true }) })),
    joined(drafting, draftRoutes(hub, drafting.drafts), followTicketPrs(hub, tickets, trail), ticketRoutes(hub, tickets, trail, reopening)),
    joined(settingsRoutes(hub), environmentRoutes(hub), sweepTestRuns(hub), loginRoutes(hub, openLogins(hub), hosts)),
    joined(todoRoutes(hub), hubRoutes(hub), mediaRoutes(hub), dictationRoutes(hub), diagramRoutes(hub, diagrams), noteRoutes(hub, logging.logs.reports.dismissed)),
    joined(automationRoutes(hub, { hosts, clones: () => monitored.monitors.data.checkouts, board: () => tickets.m.board })),
    joined(logging, logRoutes(hub, logging.logs), watcherRoutes(hub, logging.logs)),
    joined(carrying, sessionLinks, recordUsage(hub), historyRoutes(hub, past, { of: sessionLinks.of, version: sessionLinks.version, ticketUrl: tickets.url }, reopening)),
  ]
  approvals.engine.settleCutOff()
  return { hub, module: joined(...modules), engine: approvals.engine, carryOn: carrying.carryOn, past, syncDiagrams: diagrams.sync }
}
