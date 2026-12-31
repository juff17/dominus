import { join } from 'node:path'
import { type Agent, MonitorState } from '../agents/classify.ts'
import { readProposals } from '../agents/proposals.ts'
import { jsonCall } from '../core/forge.ts'
import { gitSync } from '../core/git.ts'
import { errorMessage, type logger } from '../core/log.ts'
import { run } from '../core/proc.ts'
import { closable } from '../services/agents.ts'
import type { ClosePicks } from '../services/close-picks.ts'
import { mergeCleanup } from '../services/merge-cleanup.ts'
import { monitorsDir } from '../services/monitors/attach.ts'
import { forgeCall } from '../services/monitors/autowatch.ts'
import type { HostResult } from '../services/monitors/forge.ts'
import { mergeWatch } from '../services/monitors/merges.ts'
import type { Monitors } from '../services/monitors/model.ts'
import { MonitorKind, sameUrl } from '../services/monitors/rows.ts'
import { isPrWatched, targetEnd } from '../services/monitors/watch-end.ts'
import { closeOverWatches } from '../services/monitors/watch-over.ts'
import { writeNote } from '../services/notes.ts'
import { sessionOf } from '../services/owner.ts'
import { load as settings } from '../settings/settings.ts'
import { servicesOf } from './agents.ts'
import type { Context } from './context.ts'

export const POLL_TICK_MS = 5000

const hasProposal = (a: Agent): boolean => readProposals().some(p => sessionOf(p, [a]))

export function watchMerges(ctx: Context, m: Monitors, picks: ClosePicks, log: ReturnType<typeof logger>): void {
  const svc = servicesOf(ctx)
  const call = forgeCall(jsonCall(run, 30_000))
  const merges = mergeWatch({ call, log, file: join(monitorsDir(), 'open-prs.json'), now: Date.now })
  const cleanup = mergeCleanup({
    settings,
    git: gitSync,
    note: (title, message, session) => {
      const a = ctx.agent(session)
      writeNote(title, message, { session, pane: a?.pane?.pane ?? '', pid: a?.pid ?? process.pid })
    },
    log,
    agents: () => ctx.agents(),
    prsOf: ctx.workPrsOf,
    pickOf: picks.of,
    isOpeningPr: ctx.isOpeningPr,
    hasProposal,
    closable,
    close: a => svc.close(a, ''),
    babysitLive: (pr, session) => m.running().some(r => r.kind === MonitorKind.Pr && r.m.agent.id === session && r.m.state !== MonitorState.Ended && sameUrl(r.url) === sameUrl(pr.url)),
    file: join(monitorsDir(), 'merge-cleanup.json'),
    now: Date.now,
  })
  let seen: readonly HostResult[] | null = null
  let busy = false
  setInterval(() => {
    if (busy) return
    if (!cleanup.isWanted()) {
      seen = null
      return
    }
    const hosts = m.data.hosts
    busy = true
    const step = async () => {
      if (hosts !== seen) {
        seen = hosts
        cleanup.open(hosts.flatMap(h => (h.ok ? h.prs.map(p => p.url) : [])))
        for (const ended of await merges.seen(hosts)) await cleanup.gone(ended)
        merges.save()
      }
      await cleanup.tick()
    }
    step()
      .catch(err => log.error('merge cleanup failed', { err: errorMessage(err) }))
      .finally(() => {
        busy = false
      })
  }, POLL_TICK_MS).unref()
}

export function closeEnded(ctx: Context, m: Monitors, log: ReturnType<typeof logger>): void {
  const svc = servicesOf(ctx)
  const step = closeOverWatches({
    agents: () => ctx.agents(),
    hasProposal,
    isWatched: isPrWatched,
    targetEnd: targetEnd({ hosts: () => m.data.hosts, call: forgeCall(jsonCall(run, 30_000)) }),
    closable,
    close: a => svc.close(a, ''),
    file: join(monitorsDir(), 'closed-monitors.json'),
    now: Date.now,
    log,
  })
  let busy = false
  setInterval(() => {
    if (busy) return
    busy = true
    step()
      .catch(err => log.error('ended monitors not closed', { err: errorMessage(err) }))
      .finally(() => {
        busy = false
      })
  }, POLL_TICK_MS).unref()
}
