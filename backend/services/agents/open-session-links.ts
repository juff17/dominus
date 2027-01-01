import { join } from 'node:path'
import { monitorKind } from '../../agents/classify.ts'
import type { Agent } from '../../agents/classify.ts'
import type { Past } from '../../agents/history.ts'
import { idsOf } from '../../agents/owner.ts'
import { readWhole } from '../../agents/tail.ts'
import { errorMessage, logger } from '../../core/log.ts'
import { CLAUDE_DIR } from '../../core/paths.ts'
import { withOpened } from '../../clients/forge/agent-prs.ts'
import type { HostResult } from '../../clients/forge/prs.ts'
import { sessionLinksOf } from './past-links.ts'
import { type Seen, NO_LINKS, type SessionLinks, linksIn, mergedLinks, monitorLinks, sessionLinkStore, withApproved } from './session-links.ts'
import type { PrsOf } from '../../clients/forge/agent-prs.ts'
import type { Module } from '../../server/module.ts'
import type { Context } from '../../server/context.ts'
import { forgeCall } from '../../clients/forge/call.ts'
import type { Job } from '../../core/jobs.ts'
import type { ApprovalHistory } from '../approvals/public.ts'
import type { Links } from '../tickets/public.ts'
import { monitorsDir } from '../monitors/public.ts'

const TICK_MS = 5000

export type SessionLinkNeeds = {
  prsOf: PrsOf
  snapshot: () => Seen
  approved: Pick<ApprovalHistory, 'linkedTo' | 'version'>
  links: () => Readonly<Record<string, Links>>
  hosts: () => readonly HostResult[]
  projects?: string
}

export type PastLinkReader = { of: (p: Past) => Promise<SessionLinks>; version: () => unknown }

export type OpenSessionLinks = PastLinkReader & { ofAgent: (a: Pick<Agent, 'id' | 'formerIds'>) => SessionLinks; carry: (p: Past) => Promise<void>; step: () => Promise<void> }

export function openSessionLinks(ctx: Pick<Context, 'state' | 'publish'>, src: SessionLinkNeeds): Partial<Module> & OpenSessionLinks {
  const log = logger('dominusd')
  const store = sessionLinkStore({ file: join(monitorsDir(), 'session-links.json'), call: forgeCall(), log, now: Date.now })
  const projects = src.projects ?? join(CLAUDE_DIR, 'projects')
  const recovered = new Map<string, Promise<void>>()

  function recovery(p: Past): Promise<void> {
    if (store.of(p.id)) return Promise.resolve()
    const under = recovered.get(p.id) ?? recover(p)
    recovered.set(p.id, under)
    return under
  }

  async function recover(p: Past): Promise<void> {
    const started = performance.now()
    try {
      const { monitors } = await readWhole(projects, { sessionId: p.id, cwd: p.cwd, coder: p.coder })
      const found = Object.values(monitors).map(m => ({ description: m.description, kind: monitorKind(m.command), command: m.command, startedAt: m.at }))
      if (store.add(new Map([[p.id, monitorLinks(found, p.prompt)]]))) log.info('session links recovered', { id: p.id, monitors: found.length, ms: Math.round(performance.now() - started) })
    } catch (err) {
      log.warn('session links not recovered', { id: p.id, err: errorMessage(err) })
    }
  }

  const of = async (p: Past): Promise<SessionLinks> => {
    await recovery(p)
    return sessionLinksOf(p, {
      kept: store.of(p.id) ?? NO_LINKS,
      openPrsOf: urls => withOpened(src.prsOf(p), urls, src.hosts()),
      linked: src.approved.linkedTo(p.id),
      links: src.links(),
    })
  }

  let settled: readonly HostResult[] | null = null
  async function step(): Promise<void> {
    if (!ctx.state()) return
    const snap = src.snapshot()
    store.add(linksIn(snap))
    const hosts = src.hosts()
    if (hosts === settled) return
    settled = hosts
    if (await store.settle(hosts, new Set(snap.agents.map(a => a.id)))) ctx.publish()
  }

  const jobs: Job[] = [
    { name: 'keep session links', everyMs: TICK_MS, run: step },
  ]
  return {
    jobs,
    of,
    ofAgent: a => idsOf(a).map(id => withApproved(store.of(id) ?? NO_LINKS, src.approved.linkedTo(id))).reduce((had, more) => mergedLinks(had, more)),
    step,
    version: () => [store.version(), src.approved.version(), src.links(), src.hosts().flatMap(h => h.prs.map(p => [p.url, p.head, p.title]))],
    carry: async p => {
      try {
        store.add(new Map([[p.id, await of(p)]]))
      } catch (err) {
        log.error('session links not carried', { id: p.id, err: errorMessage(err) })
      }
    },
  }
}
