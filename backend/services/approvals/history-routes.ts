import type { ApprovalHistory } from './history.ts'
import { flag, limitOf, ok, route } from '../../server/http.ts'
import { type Part, resource } from '../../server/module.ts'
import { RouteScope } from '../../server/auth.ts'

const DEFAULT_LIMIT = 500
const MOST = 5000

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
