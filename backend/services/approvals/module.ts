import type { Context } from '../../server/context.ts'
import { type Module, joined } from '../../server/module.ts'
import { changeRoutes } from './diffs/change-routes.ts'
import { flagRoutes } from './diffs/flag-routes.ts'
import { approvalHistoryRoutes } from './history-routes.ts'
import { proposalRoutes } from './routes.ts'
import { type ApprovalNeeds, type Approvals, openApprovals } from './open-engine.ts'

export type ApprovalsModule = Module & Approvals

export function openApprovalsModule(ctx: Context, needs: ApprovalNeeds): ApprovalsModule {
  const approvals = openApprovals(ctx, needs)
  return { ...joined(proposalRoutes(ctx, approvals, needs.prsOf), approvalHistoryRoutes(approvals.history), changeRoutes(ctx), flagRoutes(ctx)), ...approvals }
}
