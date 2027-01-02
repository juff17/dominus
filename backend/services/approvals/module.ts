import type { Agent } from '../../agents/classify.ts'
import type { Context } from '../../server/context.ts'
import { type Module, joined } from '../../server/module.ts'
import { changeRoutes } from './diffs/change-routes.ts'
import { flagRoutes } from './diffs/flag-routes.ts'
import { approvalHistoryRoutes } from './history-routes.ts'
import { openHandBacks } from './open-hand-backs.ts'
import { proposalRoutes } from './routes.ts'
import { watchedRoutes } from './watched-routes.ts'
import { type ApprovalNeeds, type Approvals, openApprovals } from './open-engine.ts'

export type ApprovalsModule = Module & Approvals

export function openApprovalsModule(ctx: Context, { seen, ...needs }: ApprovalNeeds & { seen: (a: Agent) => void }): ApprovalsModule {
  const approvals = openApprovals(ctx, needs)
  return { ...joined(proposalRoutes(ctx, approvals, needs.prsOf), approvalHistoryRoutes(approvals.history), changeRoutes(ctx, seen), flagRoutes(ctx), watchedRoutes(ctx, approvals.engine), openHandBacks(ctx)), ...approvals }
}
