import type { OWN_API } from '../../../backend/daemon/api.ts'
import type { Answer, Asking, InPath, Sent } from '../../../backend/server/endpoint.ts'
import type { AGENT_API } from '../../../backend/services/agents/api.ts'
import type { HISTORY_API } from '../../../backend/services/agents/history-api.ts'
import type { APPROVAL_API } from '../../../backend/services/approvals/api.ts'
import type { DIFF_API } from '../../../backend/services/approvals/diffs/api.ts'
import type { AUTOMATION_API } from '../../../backend/services/automations/api.ts'
import type { BROWSER_API } from '../../../backend/services/browser/api.ts'
import type { CHAT_API } from '../../../backend/services/chat/api.ts'
import type { LOG_API } from '../../../backend/services/logs/api.ts'
import type { WATCHER_API } from '../../../backend/services/logs/watchers-api.ts'
import type { MONITOR_API } from '../../../backend/services/monitors/api.ts'
import type { SEARCH_API } from '../../../backend/services/search/api.ts'
import type { SETTINGS_API } from '../../../backend/services/settings/api.ts'
import type { TICKET_API } from '../../../backend/services/tickets/api.ts'
import type { DRAFT_API } from '../../../backend/services/tickets/drafts-api.ts'
import type { WORKSPACE_API } from '../../../backend/services/workspace/api.ts'
import type { DIAGRAM_API } from '../../../backend/services/workspace/diagrams/api.ts'
import type { DICTATION_API } from '../../../backend/services/workspace/dictation/api.ts'
import type { HUB_API } from '../../../backend/services/workspace/hub/api.ts'
import type { TODO_API } from '../../../backend/services/workspace/todos/api.ts'
import type { Dominus } from '../preload.ts'
import { memory } from './memory.ts'

declare global {
  interface Window {
    dominus: Dominus
  }
}
export const D = (): Dominus => window.dominus
const enc = encodeURIComponent

type Served = typeof OWN_API &
  typeof AGENT_API &
  typeof HISTORY_API &
  typeof APPROVAL_API &
  typeof DIFF_API &
  typeof AUTOMATION_API &
  typeof CHAT_API &
  typeof SEARCH_API &
  typeof BROWSER_API &
  typeof LOG_API &
  typeof WATCHER_API &
  typeof MONITOR_API &
  typeof SETTINGS_API &
  typeof TICKET_API &
  typeof DRAFT_API &
  typeof WORKSPACE_API &
  typeof DIAGRAM_API &
  typeof DICTATION_API &
  typeof HUB_API &
  typeof TODO_API
export type Name = keyof Served
export type Getter = Extract<Name, `GET ${string}`>
type Params<K extends Name> = { [P in InPath<K>]: string } & Asking<Served[K]>
type Given<K extends Name> = keyof Params<K> extends never ? Record<string, never> : Params<K>
type Rest<K extends Name> = [Sent<Served[K]>] extends [never] ? [] : [body: Sent<Served[K]>]
export type Asked<K extends Name> = Rest<K> extends [] ? (Record<never, never> extends Params<K> ? [given?: Given<K>] : [given: Given<K>]) : [given: Given<K>, ...Rest<K>]
type Replies<K extends Name> = Served[K]['replies']
type Read<R> = R extends { types: readonly string[] } ? Uint8Array : Answer<R>
export type Got<K extends Name> = Read<Replies<K>[keyof Replies<K>]>
export type Ended<K extends Name> = Read<Exclude<Replies<K>[keyof Replies<K>], { ref: 'Accepted' }>>
export type Reply<T = unknown> = { status: number; type: string; body: T }

export const pages = memory({ entries: 60, size: 2_000_000, each: 400_000, settleMs: 1000 })
const CHANGES_NOTHING_KEPT = /^\/v1\/(agents\/[^/]+\/(marks|chat)|logs\/chats\/[^/]+\/view|(tickets|prs)\/refresh)\b/

export function call<T = unknown>(method: string, path: string, body?: unknown, key?: string): Promise<Reply<T>> {
  const reply = D().call(method, path, body, key) as Promise<Reply<T>>
  return method === 'GET' || CHANGES_NOTHING_KEPT.test(path) ? reply : pages.wrote(reply)
}

export function split(name: Name, given: Readonly<Record<string, unknown>> = {}): [method: string, url: string] {
  const [method, path] = name.split(' ')
  const query = new URLSearchParams()
  for (const [k, v] of Object.entries(given)) {
    if (v === undefined || path.includes(`{${k}}`)) continue
    for (const one of Array.isArray(v) ? v : [v]) query.append(k, String(one))
  }
  return [method, `${path.replace(/\{(\w+)\}/g, (_, k: string) => enc(String(given[k])))}${query.size ? `?${query}` : ''}`]
}

export const waiting = (path: string): string => `${path}${path.includes('?') ? '&' : '?'}wait=true`

export const send = <K extends Name>(name: K, ...[given, body]: Asked<K>): Promise<Reply<Got<K>>> => call<Got<K>>(...split(name, given), body)
export function sendWaiting<K extends Name>(name: K, ...[given, body]: Asked<K>): Promise<Reply<Ended<K>>> {
  const [method, path] = split(name, given)
  return call<Ended<K>>(method, waiting(path), body)
}
export const urlOf = <K extends Getter>(name: K, ...[given]: Asked<K>): string => split(name, given)[1]
type Uploads = { [K in Name]: Served[K] extends { takes: readonly string[] } ? K : never }[Name]
export const upload = <K extends Uploads>(name: K, given: Params<K>, bytes: Uint8Array, type: string): Promise<Reply<Got<K>>> => D().upload(split(name, given)[1], bytes, type) as Promise<Reply<Got<K>>>
