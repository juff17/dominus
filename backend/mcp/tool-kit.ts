import type { ApiReply } from '../core/api.ts'
import type { Api } from './client.ts'

export type Schema = Record<string, unknown>
export type Args = Record<string, unknown>
export type ToolResult = { text: string; isError?: boolean }
export type Op = { id: string; method: string; path: string }
export type ToolContext = { api: Api; sleep: (ms: number) => Promise<unknown>; now: () => number; caller?: number }

export class Interrupted extends Error {}

export type Tool = {
  name: string
  description: string
  inputSchema: Schema
  isReadOnly: boolean
  op: Op | null
  run: (args: Args, cx: ToolContext) => Promise<ToolResult>
}

export const obj = (properties: Record<string, Schema>, required: string[] = []): Schema => ({ type: 'object', properties, required, additionalProperties: false })
export const prop = (description: string, extra: Schema = {}): Schema => ({ type: 'string', description, ...extra })

export const PR_URL = prop('The GitHub or GitLab PR link', { format: 'uri' })
export const PIPELINE_URL = prop('The GitLab pipeline or GitHub Actions run link, for a pipeline outside a PR (give it instead of prUrl)', { format: 'uri' })

export const pretty = (v: unknown): string => (typeof v === 'string' ? v : JSON.stringify(v, null, 2))

type Problem = { type?: string; title?: string; detail?: string; errors?: { field: string; message: string }[] }

export function problemText(r: ApiReply, op: Op): string {
  const p = (typeof r.body === 'object' && r.body ? r.body : {}) as Problem
  if ((r.status === 404 || r.status === 403) && p.title === 'No such route') return `dominusd doesn't serve ${op.method} ${op.path} yet: it needs a newer Dominus`
  const errors = (p.errors ?? []).map(e => `${e.field}: ${e.message}`)
  return [`${p.title ?? `dominusd answered ${r.status}`}${p.type ? ` (${r.status} ${p.type})` : ''}`, p.detail, ...errors].filter(Boolean).join('\n')
}

export const reply = (r: ApiReply, op: Op): ToolResult => (r.status >= 200 && r.status < 300 ? { text: r.status === 204 ? 'Done.' : pretty(r.body) } : { text: problemText(r, op), isError: true })

export const enc = encodeURIComponent

export function apiTool(name: string, description: string, inputSchema: Schema, op: Op, ask: (a: Args) => { path?: string; body?: unknown } = () => ({})): Tool {
  return {
    name,
    description,
    inputSchema,
    isReadOnly: op.method === 'GET',
    op,
    run: async (args, cx) => {
      const { path = op.path, body } = ask(args)
      return reply(await cx.api.call(op.method, path, body), op)
    },
  }
}

export const some = (a: Args, keys: readonly string[]): Args => Object.fromEntries(keys.filter(k => a[k] !== undefined).map(k => [k, a[k]]))

export const WAIT_MOST_S = 600
export const POLL_MS = 2000
