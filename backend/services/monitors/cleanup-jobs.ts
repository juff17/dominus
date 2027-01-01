import { join } from 'node:path'
import { type Agent, MonitorState } from '../../agents/classify.ts'
import { readProposals } from '../../agents/proposals.ts'
import { git } from '../../core/git.ts'
import type { Logger } from '../../core/log.ts'
import { closable } from '../../agents/control.ts'
import { agentsIn } from '../../agents/folders.ts'
import { removalsDir } from '../../agents/remove-worktree.ts'
import type { ClosePicks } from './close-picks.ts'
import { mergeCleanup } from './merge-cleanup.ts'
import { monitorsDir } from './attach.ts'
import type { HostResult } from '../../clients/forge/prs.ts'
import { mergeWatch } from './merges.ts'
import type { Monitors } from './model.ts'
import { MonitorKind } from './rows.ts'
import { isPrWatched, targetEnd } from './watch-end.ts'
import { closeOverWatches } from './watch-over.ts'
import { byId, isIdOf, sessionOf } from '../../agents/owner.ts'
import { load as settings } from '../../settings/settings.ts'
import type { Result } from '../../core/result.ts'
import type { AgentPrs } from './agent-work.ts'
import type { Context } from '../../server/context.ts'
import { sameUrl } from '../../core/pr-label.ts'
import { forgeCall } from '../../clients/forge/call.ts'
import type { Job } from '../../core/jobs.ts'
import { writeNote } from '../workspace/public.ts'

export const POLL_TICK_MS = 5000

const hasProposal = (a: Agent): boolean => readProposals().some(p => sessionOf(p, [a]))

export type CleanupDeps = { prs: AgentPrs; picks: ClosePicks; close: (a: Agent) => Promise<Result> }

export function watchMerges(ctx: Context, m: Monitors, { prs, picks, close }: CleanupDeps, log: Logger): Job[] {
  const call = forgeCall()
  const merges = mergeWatch({ call, log, file: join(monitorsDir(), 'open-prs.json'), now: Date.now })
  const cleanup = mergeCleanup({
    settings,
    git,
    removals: removalsDir(),
    isUsed: (worktree, session) => !ctx.state()?.isListed || agentsIn(worktree, ctx.agents(), session).length > 0,
    note: (title, message, session) => {
      const a = byId(ctx.agents(), session)
      writeNote(title, message, { session, pane: a?.pane?.pane ?? '', pid: a?.pid ?? process.pid })
    },
    log,
    agents: () => ctx.agents(),
    prsOf: prs.workPrsOf,
    pickOf: session => picks.of(session, ctx.agent(session)?.formerIds),
    isOpeningPr: prs.isOpeningPr,
    hasProposal,
    closable,
    close,
    babysitLive: (pr, session) => m.running().some(r => r.kind === MonitorKind.Pr && isIdOf(r.m.agent, session) && r.m.state !== MonitorState.Ended && sameUrl(r.url) === sameUrl(pr.url)),
    file: join(monitorsDir(), 'merge-cleanup.json'),
    now: Date.now,
  })
  let seen: readonly HostResult[] | null = null
  return [
    {
      name: 'clean up merges',
      everyMs: POLL_TICK_MS,
      run: async () => {
        if (!cleanup.isWanted()) {
          seen = null
          return
        }
        const hosts = m.data.hosts
        if (hosts !== seen && ctx.state()?.isListed) {
          seen = hosts
          cleanup.open(hosts.flatMap(h => (h.ok ? h.prs.map(p => p.url) : [])))
          for (const ended of await merges.seen(hosts)) await cleanup.gone(ended)
          merges.save()
        }
        await cleanup.tick()
      },
    },
  ]
}

export function closeEnded(ctx: Context, m: Monitors, close: CleanupDeps['close'], log: Logger): Job[] {
  const step = closeOverWatches({
    agents: () => ctx.agents(),
    hasProposal,
    isWatched: isPrWatched,
    targetEnd: targetEnd({ hosts: () => m.data.hosts, call: forgeCall() }),
    closable,
    close,
    file: join(monitorsDir(), 'closed-monitors.json'),
    now: Date.now,
    log,
  })
  return [{ name: 'close ended monitors', everyMs: POLL_TICK_MS, run: step }]
}
