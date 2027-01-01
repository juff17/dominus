import type { History, Past } from '../../agents/history.ts'
import type { Agent } from '../../agents/classify.ts'
import { idsOf } from '../../agents/owner.ts'
import { agentClients } from '../../agents/clients.ts'
import { logger } from '../../core/log.ts'
import { load as settings } from '../../settings/settings.ts'
import { type TicketsService, ticketsService } from './service.ts'
import { prefsOf, setupOf, world } from './ticket-world.ts'
import { type TicketsModel, startModel, ticketsOfAgents } from './board.ts'
import { type TrailWorld, liveOf, reviewedUrls } from './trail.ts'
import { followPrs } from './follow.ts'
import { type RemotesOf, checkoutRemotes } from '../../clients/forge/agent-prs.ts'
import type { HostResult } from '../../clients/forge/prs.ts'
import type { Result } from '../../core/result.ts'
import { type Context, actionBody } from '../../server/context.ts'
import { forgeCall } from '../../clients/forge/call.ts'
import type { Module } from '../../server/module.ts'
import type { Job } from '../../core/jobs.ts'
import type { Opened } from '../../clients/forge/opened.ts'
import type { PrMonitor } from '../monitors/public.ts'
import { writeNote } from '../workspace/public.ts'

const log = logger('dominusd')

export type OpenedBy = (session: string) => readonly Opened[]
export type Tickets = { m: TicketsModel; svc: TicketsService; envFile: string; isOpened: boolean; reviewedBy: (a: Agent) => readonly string[]; ofAgents: () => Record<string, string[]>; url: (key: string) => string }

export type TicketNeeds = {
  hosts: () => readonly HostResult[]
  monitorsNow: () => (url: string) => PrMonitor[]
  past: History
  openedBy: OpenedBy
  reopenRefused: (p: Past) => { code: string; message: string } | null
  reopen: (p: Past) => Promise<Result<{ jobId: string }>>
  closeWriter: (a: Agent) => Promise<Result>
}

const FOLLOW_TICK_MS = 5000

export function pastsMemo(past: History): (onBoard: ReadonlySet<string>) => Past[] {
  let key = ''
  let pasts: Past[] = []
  return onBoard => {
    const next = `${past.version()}|${[...onBoard].sort().join(',')}`
    if (next !== key) {
      pasts = past.list(onBoard)
      key = next
    }
    return pasts
  }
}

export const onBoardOf = (agents: readonly { id: string }[]): Set<string> => new Set(agents.map(a => a.id))

function trailWorld(ctx: Pick<Context, 'agents'>, src: Pick<TicketNeeds, 'hosts'>, remotes: RemotesOf, pasts: ReturnType<typeof pastsMemo>): TrailWorld {
  const agents = ctx.agents()
  return { live: liveOf(agents), pasts: pasts(onBoardOf(agents)), hosts: src.hosts(), remotes, now: Date.now() }
}

export function followTicketPrs(ctx: Context, k: Tickets, src: Pick<TicketNeeds, 'hosts' | 'past'>): Partial<Module> {
  const remotes = checkoutRemotes()
  const pasts = pastsMemo(src.past)
  const follow = followPrs({
    links: () => k.m.links,
    tickets: () => (k.m.board ? [...k.m.board.unassigned, ...k.m.board.mine].map(x => x.key) : []),
    setLinks: links => k.svc.setLinks(links),
    trail: () => trailWorld(ctx, src, remotes, pasts),
    call: forgeCall(),
    log,
    now: Date.now,
  })
  let seen: readonly HostResult[] | null = null
  const jobs: Job[] = [
    {
      name: 'follow ticket prs',
      everyMs: FOLLOW_TICK_MS,
      run: async () => {
        const hosts = src.hosts()
        if (hosts === seen || !Object.keys(k.m.links).length) return
        seen = hosts
        if (await follow.step()) ctx.publish()
      },
    },
  ]
  return { jobs }
}

export function openTickets(ctx: Context, openedBy: OpenedBy): Tickets {
  const w = world(() => ctx.agents(), agentClients(logger('tickets')).start, {
    isListed: () => ctx.state()?.isListed ?? false,
    isStopping: ctx.isEnding,
    note: (title, message) => void writeNote(title, message, { session: '', pane: '', pid: process.pid }, { isKept: true }),
    act: (name, fields, run) => ctx.act({ isWaiting: true }, name, fields, async () => actionBody(await run())),
  })
  const m = startModel(setupOf(w), prefsOf(settings()))
  const svc = ticketsService(m, w)
  svc.load()
  return { m, svc, envFile: w.envFile, isOpened: false, reviewedBy: a => reviewedUrls(m.links, a), ofAgents: () => agentTickets(m.links, ctx.agents(), openedBy), url: svc.url }
}

export function agentTickets(links: TicketsModel['links'], agents: readonly Agent[], openedBy: OpenedBy): Record<string, string[]> {
  const linked = ticketsOfAgents({ links, agents: [...agents] })
  return Object.fromEntries(
    agents.flatMap(a => {
      const { id } = a
      const keys = [...new Set([linked[id]?.key ?? '', ...idsOf(a).flatMap(openedBy).map(o => o.ticket)].filter(Boolean))]
      return keys.length ? [[id, keys]] : []
    }),
  )
}
