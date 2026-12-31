import { type Proposal, runningNow } from '../../agents/proposals.ts'
import { alwaysPlaces } from './decisions.ts'
import { commentLink } from './review.ts'
import type { Context } from '../../server/context.ts'
import type { PrsOf } from '../../clients/forge/agent-prs.ts'
import { summary } from './summary.ts'

export function fullProposal(p: Proposal, ctx: Context, prsOf: PrsOf) {
  return {
    ...summary(p, ctx.agents(), prsOf),
    pr: p.pr ?? null,
    body: p.body ?? null,
    bodyWas: p.body_was ?? null,
    briefing: p.briefing ?? null,
    thread: p.thread ?? null,
    comment: p.comment ? { ...(p.comment as object), url: commentLink(p) } : null,
    context: p.context ?? null,
    alwaysPlaces: alwaysPlaces(p),
    push:
      p.kind === 'push' || p.kind === 'open'
        ? {
            local: p.local ?? '',
            branch: p.branch ?? '',
            remote: p.remote ?? '',
            command: p.command ?? '',
            worktree: p.worktree ?? '',
            lease: p.lease ?? '',
            head: p.head ?? '',
            commits: p.commits ?? [],
            removes: p.removes ?? [],
            checks: p.checks ?? [],
          }
        : null,
    open: p.kind === 'open' ? { title: p.pr_title ?? '', base: p.base ?? '', from: p.from ?? '' } : null,
    job: p.job ?? null,
    notice: p.kind === 'notice' ? { category: p.category ?? '', cause: p.cause ?? '', fix: p.fix ?? '' } : null,
    onto: p.onto ?? null,
    images: p.images ?? [],
    files: p.files ?? [],
    isShownOnly: p.is_shown_only === true,
    isSkippingImages: p.skip_images === true,
    noShots: p.no_shots ?? null,
  }
}

export const proposalRecord = (p: Proposal & { running?: unknown }) => ({ ...p, isRunning: runningNow(p.running) })
