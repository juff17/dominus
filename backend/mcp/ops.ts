import type { Sent } from '../server/endpoint.ts'
import type { APPROVAL_API } from '../services/approvals/api.ts'
import type { DIFF_API } from '../services/approvals/diffs/api.ts'
import type { AUTOMATION_API } from '../services/automations/api.ts'
import type { LOG_API } from '../services/logs/api.ts'
import type { WATCHER_API } from '../services/logs/watchers-api.ts'
import type { MONITOR_API } from '../services/monitors/api.ts'
import type { SETTINGS_API } from '../services/settings/api.ts'
import type { TICKET_API } from '../services/tickets/api.ts'
import type { DRAFT_API } from '../services/tickets/drafts-api.ts'
import type { WORKSPACE_API } from '../services/workspace/api.ts'
import type { TODO_API } from '../services/workspace/todos/api.ts'
import { type Args, type Op, some } from './tool-kit.ts'

type Served = typeof APPROVAL_API & typeof AUTOMATION_API & typeof DIFF_API & typeof DRAFT_API & typeof LOG_API & typeof MONITOR_API & typeof SETTINGS_API & typeof TICKET_API & typeof TODO_API & typeof WATCHER_API & typeof WORKSPACE_API
type Name = keyof Served & string
type Fields<B> = B extends unknown ? keyof B & string : never

export function op<K extends Name>(name: K, id: Served[K]['id']): Op {
  const [method, path] = name.split(' ')
  return { id, method, path }
}

export const sent = <K extends Name>(_name: K, a: Args, fields: readonly Fields<Sent<Served[K]>>[]): Args => some(a, fields)

type Proposal = Sent<Served['POST /v1/proposals']>
type OfKind<K, P = Proposal> = P extends { kind: infer Kinds } ? (K extends Kinds ? P : never) : never
export const proposed = <K extends Proposal['kind']>(kind: K, a: Args, fields: readonly Exclude<Fields<OfKind<K>>, 'kind'>[]): Args => ({ kind, ...some(a, fields) })
