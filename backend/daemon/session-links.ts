import { join } from 'node:path'
import { monitorKind } from '../agents/classify.ts'
import type { Past } from '../agents/history.ts'
import { transcriptReader } from '../agents/tail.ts'
import { jsonCall } from '../core/forge.ts'
import { errorMessage, logger } from '../core/log.ts'
import { CLAUDE_DIR } from '../core/paths.ts'
import { run } from '../core/proc.ts'
import type { ApprovalHistory } from '../services/approval-history.ts'
import { withOpened } from '../services/monitors/agent-prs.ts'
import { monitorsDir } from '../services/monitors/attach.ts'
import { forgeCall } from '../services/monitors/autowatch.ts'
import type { HostResult } from '../services/monitors/forge.ts'
import { sessionLinksOf } from '../services/past-links.ts'
import { NO_LINKS, type SessionLinks, linksIn, monitorLinks, sessionLinkStore, withApproved } from '../services/session-links.ts'
import type { Links } from '../services/tickets/board.ts'
import type { Context } from './context.ts'

const TICK_MS = 5000
const CALL_MS = 30_000

type Sources = {
  approved: Pick<ApprovalHistory, 'linkedTo' | 'version'>
  links: () => Readonly<Record<string, Links>>
  hosts: () => readonly HostResult[]
  projects?: string
}

export type PastLinkReader = { of: (p: Past) => SessionLinks; version: () => unknown }

export function openSessionLinks(ctx: Context, src: Sources): PastLinkReader & { carry: (p: Past) => void; step: () => Promise<void> } {
  const log = logger('dominusd')
  const store = sessionLinkStore({ file: join(monitorsDir(), 'session-links.json'), call: forgeCall(jsonCall(run, CALL_MS)), log, now: Date.now })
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
      openPrsOf: urls => withOpened(ctx.prsOf(p), urls, src.hosts()),
      linked: src.approved.linkedTo(p.id),
      links: src.links(),
    })
  }

  let settled: readonly HostResult[] | null = null
  async function step(): Promise<void> {
    if (!ctx.state()) return
    const snap = ctx.snapshot({ revs: false })
    store.add(linksIn(snap))
    const hosts = src.hosts()
    if (hosts === settled) return
    settled = hosts
    if (await store.settle(hosts, new Set(snap.agents.map(a => a.id)))) ctx.publish()
  }

  let busy = false
  setInterval(() => {
    if (busy) return
    busy = true
    step()
      .catch(err => log.error('session links not kept', { err: errorMessage(err) }))
      .finally(() => {
        busy = false
      })
  }, TICK_MS).unref()

  ctx.linksFrom(id => withApproved(store.of(id) ?? NO_LINKS, src.approved.linkedTo(id)))

  return {
    of,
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
