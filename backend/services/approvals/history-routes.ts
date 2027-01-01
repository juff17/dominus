import type { ApprovalHistory } from './history.ts'
import { idsOf } from '../../agents/owner.ts'
import { type Part, resource } from '../../server/module.ts'
import { serving } from '../../server/serve.ts'
import { APPROVAL_API } from './api.ts'

export function approvalHistoryRoutes(past: ApprovalHistory): Part {
  const resources = [resource('approval history', past.version)]
  const routes = [serving(APPROVAL_API)('GET /v1/approval-history', ({ query: { q, limit, whole, before }, caller, answer }) => answer(200, past.list({ q, limit, isWhole: whole, agentId: caller ? idsOf(caller) : undefined, before })))]
  return { routes, resources }
}
