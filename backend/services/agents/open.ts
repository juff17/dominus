import { git } from '../../core/git.ts'
import { CLAUDE_DIR } from '../../core/paths.ts'
import { agentClients } from '../../agents/clients.ts'
import { type CleanupWorld, closeWithTree } from './close-cleanup.ts'
import { load as settings } from '../../settings/settings.ts'
import { type AgentServices, agentServices } from '../../agents/control.ts'
import { finishRemovals, removalsDir } from '../../agents/remove-worktree.ts'
import type { Job } from '../../core/jobs.ts'
import type { Context } from '../../server/context.ts'
import { writeNote } from '../workspace/public.ts'

export type Propose = (req: Record<string, unknown>, session: string) => Promise<unknown>

export function openAgentServices(ctx: Context, propose: Propose): AgentServices {
  const { run, tabs, host, start, claude } = agentClients(ctx.log)
  return withTreeCleanup(ctx, propose, agentServices({ run, tabs, host, start, claude, claudeDir: CLAUDE_DIR, agents: ctx.agents, now: Date.now, log: ctx.log, fetchFirst: () => settings()['worktree.fetch'] }))
}

function withTreeCleanup(ctx: Context, propose: Propose, svc: AgentServices): AgentServices {
  const w: CleanupWorld = {
    settings,
    git,
    removals: removalsDir(),
    agents: () => (ctx.state()?.isListed ? ctx.agents() : null),
    propose,
    note: (title, message, session) => void writeNote(title, message, { session, pane: '', pid: process.pid }),
    log: ctx.log,
  }
  return {
    ...svc,
    close: (a, place, o) => closeWithTree(a, () => svc.close(a, place, o), o?.isAsked ?? false, w),
  }
}

export const removalJob = (ctx: Context): Job => ({
  name: 'finish worktree removals',
  everyMs: 3_600_000,
  firstMs: 5000,
  run: () => finishRemovals({ git, removals: removalsDir(), log: ctx.log }),
})
