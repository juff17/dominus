import { join } from 'node:path'
import { STATE } from '../core/paths.ts'
import { type ApprovalHistory, approvalHistory, settledOf } from '../services/approval-history.ts'
import { By, fileStore } from '../services/proposals/engine.ts'
import { sharedEngine } from '../services/proposals/kinds.ts'
import type { Stored } from '../services/proposals/types.ts'
import { summary } from '../services/snapshot.ts'
import type { Context } from './context.ts'
import { type Route, ok, route } from './http.ts'
import { RouteScope } from './auth.ts'

const DEFAULT_LIMIT = 500
const MOST = 5000

const approverOf = (p: Stored): By => ((p.result as { auto?: unknown } | undefined)?.auto === true ? By.Auto : p.approved_by === 'agent' ? By.Agent : By.User)

export function openApprovalHistory(ctx: Context): ApprovalHistory {
  const past = approvalHistory({ file: join(STATE, 'approval-history.json'), log: ctx.log })
  const settled = (p: Stored, by: By) => settledOf(p, by, x => summary(x, ctx.agents(), ctx.prsOf))
  if (past.isNew()) {
    const found = fileStore()
      .every()
      .flatMap(p => settled(p, approverOf(p)) ?? [])
    try {
      past.add(found)
      ctx.log.info('approval history started', { n: found.length })
    } catch (err) {
      ctx.log.warn('approval history not started', { err })
    }
  }
  sharedEngine().onSettled((p, _status, by) => {
    const entry = settled(p, by)
    if (entry) past.add([entry])
  })
  return past
}

export function approvalHistoryRoutes(ctx: Context, past: ApprovalHistory): Route[] {
  ctx.resource('/v1/approval-history', past.version)
  ctx.openedFrom(past.openedBy, past.openersOf)
  return [
    route('GET', '/v1/approval-history', RouteScope.Read, req => {
      const limit = Math.min(MOST, Math.max(1, Number(req.query.get('limit') ?? DEFAULT_LIMIT) || DEFAULT_LIMIT))
      return ok(past.list(req.query.get('q') ?? '', limit, req.query.get('whole') === 'true'))
    }),
  ]
}
