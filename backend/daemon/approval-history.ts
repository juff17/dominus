import { join } from 'node:path'
import { STATE } from '../core/paths.ts'
import { type ApprovalHistory, approvalHistory, missedOf, settledOf } from '../services/approval-history.ts'
import { type By, fileStore } from '../services/proposals/engine.ts'
import { sharedEngine } from '../services/proposals/kinds.ts'
import type { Stored } from '../services/proposals/types.ts'
import { summary } from '../services/snapshot.ts'
import type { Links } from '../services/tickets/board.ts'
import type { Context } from './context.ts'
import { type Route, ok, route } from './http.ts'

const DEFAULT_LIMIT = 500
const MOST = 5000

const approverOf = (p: Stored): By => ((p.result as { auto?: unknown } | undefined)?.auto === true ? 'auto' : p.approved_by === 'agent' ? 'agent' : 'user')

type TicketLinks = () => Record<string, Links>

function openApprovalHistory(ctx: Context, links: TicketLinks): ApprovalHistory {
  const past = approvalHistory({ file: join(STATE, 'approval-history.json'), log: ctx.log, links })
  const settled = (p: Stored, by: By) => settledOf(p, by, x => summary(x, ctx.agents(), ctx.prsOf))
  const store = fileStore()
  try {
    if (past.isNew()) {
      const found = store.every().flatMap(p => settled(p, approverOf(p)) ?? [])
      past.add(found)
      ctx.log.info('approval history started', { n: found.length })
    }
    const missed = missedOf(store.history(), past.list().approvals)
    if (missed.length) {
      past.add(missed)
      ctx.log.info('approval history filled from the log', { n: missed.length })
    }
  } catch (err) {
    ctx.log.warn('approval history not filled', { err })
  }
  sharedEngine().onSettled((p, _status, by) => {
    const entry = settled(p, by)
    if (entry) past.add([entry])
  })
  return past
}

export function approvalHistoryRoutes(ctx: Context, links: TicketLinks, past: ApprovalHistory = openApprovalHistory(ctx, links)): Route[] {
  ctx.resource('/v1/approval-history', () => [past.version(), links()])
  return [
    route('GET', '/v1/approval-history', 'read', req => {
      const limit = Math.min(MOST, Math.max(1, Number(req.query.get('limit') ?? DEFAULT_LIMIT) || DEFAULT_LIMIT))
      return ok(past.list(req.query.get('q') ?? '', limit))
    }),
  ]
}
