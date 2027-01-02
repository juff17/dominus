import type { Job as BgJob } from '../agents/stopped.ts'
import type { Agent, Last } from '../agents/classify.ts'
import type { History } from '../agents/history.ts'
import { readProposals } from '../agents/proposals.ts'
import type { Logger } from '../core/log.ts'
import { type Module, joined } from '../server/module.ts'
import { APIS } from './apis.ts'
import { load } from '../settings/settings.ts'
import { type SnapshotLinks, buildSnapshot } from './snapshot.ts'
import type { Tokens } from '../server/auth.ts'
import { openAutomationsModule } from '../services/automations/module.ts'
import { type Hub, createHub } from './context.ts'
import type { McpAccess } from './mcp-sessions.ts'
import { oldRoutes } from './old/routes.ts'
import { ownRoutes } from './own-routes.ts'
import { openSettingsModule } from '../services/settings/module.ts'
import { openLogsModule } from '../services/logs/module.ts'
import { type TicketsModule, openTicketsModule } from '../services/tickets/module.ts'
import { type ApprovalsModule, openApprovalsModule } from '../services/approvals/module.ts'
import { type MonitorsModule, openMonitorsModule } from '../services/monitors/module.ts'
import { type AgentsModule, openAgentsModule } from '../services/agents/module.ts'
import { openLoadModule } from '../services/load/module.ts'
import { openChatModule } from '../services/chat/module.ts'
import { openSearchModule } from '../services/search/module.ts'
import { openWorkspaceModule } from '../services/workspace/module.ts'
import { writeNote } from '../services/workspace/public.ts'
import { openDataModule } from '../services/data/module.ts'
import type { Data } from '../services/data/public.ts'
import type { CarryOn } from '../services/agents/public.ts'
import { agentsIn } from '../agents/folders.ts'

type Outside = {
  log: Logger
  tokens: Tokens
  mcp: McpAccess
  bgJobs: () => readonly BgJob[] | null
  lastSaid: (a: Agent) => Last | null
  data: Data
  stop: (by: string) => void
  isEnding: () => boolean
}

export type Connected = {
  hub: Hub
  module: Module
  engine: ApprovalsModule['engine']
  carryOn: CarryOn
  past: History
  isResuming: () => boolean
  isInstalling: () => boolean
  syncDiagrams: () => void
  sweepImages: () => void
  letLoadGo: () => void
}

export function connect({ log, tokens, mcp, bgJobs, lastSaid, data, stop, isEnding }: Outside): Connected {
  const links: SnapshotLinks = {
    prsOf: a => monitors.prs.prsOf(a),
    listedPrsOf: a => monitors.prs.listedPrsOf(a),
    prOf: url => monitors.prs.prOf(url),
    openersOf: url => approvals.history.openersOf(url),
    ticketsOf: () => tickets.ofAgents(),
    linksOf: a => agents.linksOf(a),
    closesOf: a => monitors.closesWhenMerged(a),
  }
  const hub = createHub({ log, isEnding, apis: APIS, sendsChanges: () => load()['api.sendChanges'], modules: () => modules, snapshot: seen => buildSnapshot({ ...seen, proposals: readProposals() }, links) })
  const openedBy: ApprovalsModule['history']['openedBy'] = session => approvals.history.openedBy(session)

  const agents: AgentsModule = openAgentsModule(hub, {
    bgJobs,
    lastSaid,
    propose: (req, session) => approvals.engine.propose(req, { session, pane: '', tmux: '' }),
    approved: { linkedTo: session => approvals.history.linkedTo(session), version: () => approvals.history.version() },
    hosts: () => monitors.hosts(),
    prsOf: a => monitors.prs.prsOf(a),
    links: () => tickets.links(),
    ticketUrl: key => tickets.url(key),
    snapshot: () => hub.snapshot(),
  })
  const monitors: MonitorsModule = openMonitorsModule(hub, {
    openedBy,
    reviewedBy: a => tickets.reviewedBy(a),
    retrying: { propose: (...asked) => approvals.engine.propose(...asked), dismiss: id => approvals.engine.dismiss(id) },
    close: (a, o) => agents.control.close(a, '', o),
  })
  const approvals: ApprovalsModule = openApprovalsModule(hub, {
    seen: a => agents.control.seen(a),
    prsOf: monitors.prs.prsOf,
    refresh: data.sweepWaiting,
    usersOf: path => (hub.state()?.isListed ? agentsIn(path, hub.agents()) : null),
  })
  const tickets: TicketsModule = openTicketsModule(hub, {
    hosts: monitors.hosts,
    monitorsNow: monitors.monitorsNow,
    past: agents.past,
    openedBy,
    reopenRefused: agents.reopenRefused,
    reopen: agents.reopen,
    closeWriter: a => agents.control.close(a, ''),
  })
  const chat = openChatModule(hub)
  const loads = openLoadModule(hub)
  const search = openSearchModule(hub, agents.past)
  const logs = openLogsModule(hub, { agents: agents.control, isCut: agents.carryOn.isWaiting })
  const workspace = openWorkspaceModule(hub, { past: agents.past, noteDismissed: logs.noteDismissed })
  const settings = openSettingsModule(hub, monitors.hosts)
  const automations = openAutomationsModule(hub, { hosts: monitors.hosts, clones: monitors.clones, board: tickets.board, site: tickets.site })

  const saved = openDataModule(hub, data, (title, message) => void writeNote(title, message, { session: '', pane: '', pid: process.pid }, { isKept: true }))

  const modules: readonly Module[] = [joined(ownRoutes(hub, { tokens, mcp, stop })), saved, agents, loads, chat, search, approvals, monitors, tickets, logs, workspace, settings, automations]
  approvals.engine.settleCutOff()
  const all = joined(...modules)
  return { hub, module: { ...all, routes: [...all.routes, ...oldRoutes(hub, all.routes)] }, engine: approvals.engine, carryOn: agents.carryOn, past: agents.past, isResuming: logs.isResuming, isInstalling: workspace.isInstalling, syncDiagrams: workspace.syncDiagrams, sweepImages: workspace.sweepImages, letLoadGo: loads.letGo }
}
