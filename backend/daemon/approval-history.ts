import { type ApprovalHistory, settledOf } from '../services/approval-history.ts'
import { By, type Engine, fileStore } from '../services/proposals/engine.ts'
import type { Stored } from '../services/proposals/types.ts'
import { summary } from '../services/snapshot.ts'
import type { PrsOf } from '../clients/forge/agent-prs.ts'
import type { Context } from '../server/context.ts'
import { flag, limitOf, ok, route } from '../server/http.ts'
import { type Part, resource } from '../server/module.ts'
import { RouteScope } from '../server/auth.ts'

const DEFAULT_LIMIT = 500
const MOST = 5000

const approverOf = (p: Stored): By => ((p.result as { auto?: unknown } | undefined)?.auto === true ? By.Auto : p.approved_by === 'agent' ? By.Agent : By.User)

export function keepHistory(ctx: Context, past: ApprovalHistory, engine: Pick<Engine, 'onSettled'>, prsOf: PrsOf): void {
  const settled = (p: Stored, by: By) => settledOf(p, by, x => summary(x, ctx.agents(), prsOf))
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
  engine.onSettled((p, _status, by) => {
    const entry = settled(p, by)
    if (entry) past.add([entry])
  })
}

export function approvalHistoryRoutes(past: ApprovalHistory): Part {
  const resources = [resource('/v1/approval-history', past.version)]
  const routes = [
    route('GET', '/v1/approval-history', RouteScope.Read, req => {
      const limit = limitOf(req.query, DEFAULT_LIMIT, MOST)
      return ok(past.list(req.query.get('q') ?? '', limit, flag(req.query, 'whole'), req.caller?.id))
    }),
  ]
  return { routes, resources }
}
