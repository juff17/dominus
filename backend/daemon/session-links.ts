import { join } from 'node:path'
import { monitorKind } from '../agents/classify.ts'
import type { Past } from '../agents/history.ts'
import { transcriptReader } from '../agents/tail.ts'
import { errorMessage, logger } from '../core/log.ts'
import { CLAUDE_DIR } from '../core/paths.ts'
import { withOpened } from '../clients/forge/agent-prs.ts'
import { monitorsDir } from '../services/monitors/attach.ts'
import type { HostResult } from '../clients/forge/prs.ts'
import { sessionLinksOf } from '../services/past-links.ts'
import { NO_LINKS, type SessionLinks, linksIn, monitorLinks, sessionLinkStore, withApproved } from '../services/session-links.ts'
import type { PrsOf } from '../clients/forge/agent-prs.ts'
import type { Module } from '../server/module.ts'
import type { Snapshot } from '../services/snapshot.ts'
import type { Context } from '../server/context.ts'
import { forgeCall } from '../clients/forge/call.ts'
import type { Job } from '../core/jobs.ts'
import type { ApprovalHistory } from '../services/approvals/public.ts'
import type { Links } from '../services/tickets/public.ts'

const TICK_MS = 5000

type Sources = {
  prsOf: PrsOf
  snapshot: () => Pick<Snapshot, 'agents' | 'families'>
  approved: Pick<ApprovalHistory, 'linkedTo' | 'version'>
  links: () => Readonly<Record<string, Links>>
  hosts: () => readonly HostResult[]
  projects?: string
}

export type PastLinkReader = { of: (p: Past) => SessionLinks; version: () => unknown }

export type OpenSessionLinks = PastLinkReader & { ofAgent: (id: string) => SessionLinks; carry: (p: Past) => void; step: () => Promise<void> }

export function openSessionLinks(ctx: Pick<Context, 'state' | 'publish'>, src: Sources): Partial<Module> & OpenSessionLinks {
  const log = logger('dominusd')
  const store = sessionLinkStore({ file: join(monitorsDir(), 'session-links.json'), call: forgeCall(), log, now: Date.now })
  const projects = src.projects ?? join(CLAUDE_DIR, 'projects')
  const recovered = new Set<string>()

  function recover(p: Past): void {
    if (recovered.has(p.id) || store.of(p.id)) return
    recovered.add(p.id)
    const started = performance.now()
    try {
      const { monitors } = transcriptReader(projects).read({ sessionId: p.id, cwd: p.cwd, coder: p.coder })
      const found = Object.values(monitors).map(m => ({ description: m.description, kind: monitorKind(m.command), command: m.command, startedAt: m.at }))
      if (store.add(new Map([[p.id, monitorLinks(found, p.prompt)]]))) log.info('session links recovered', { id: p.id, monitors: found.length, ms: Math.round(performance.now() - started) })
    } catch (err) {
      log.warn('session links not recovered', { id: p.id, err: errorMessage(err) })
    }
  }

  const of = (p: Past): SessionLinks => {
    recover(p)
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
    ofAgent: id => withApproved(store.of(id) ?? NO_LINKS, src.approved.linkedTo(id)),
    step,
    version: () => [store.version(), src.approved.version(), src.links(), src.hosts().flatMap(h => h.prs.map(p => [p.url, p.head, p.title]))],
    carry: p => {
      try {
        store.add(new Map([[p.id, of(p)]]))
      } catch (err) {
        log.error('session links not carried', { id: p.id, err: errorMessage(err) })
      }
    },
  }
}
