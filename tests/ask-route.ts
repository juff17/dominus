import assert from 'node:assert/strict'
import type { Agent } from '../backend/agents/classify.ts'
import type { Reply, Request, Route } from '../backend/server/http.ts'

export type AskedOf = { params?: Record<string, string>; query?: string; body?: unknown; caller?: Agent }

export async function askRoute(routes: readonly Route[], name: string, { params = {}, query = '', body = {}, caller }: AskedOf = {}): Promise<Reply> {
  const [method, path] = name.split(' ')
  const route = routes.find(r => r.method === method && r.path === path)
  assert.ok(route, name)
  const req: Request = { method, path, params, headers: {}, query: new URLSearchParams(query), body: async () => body, raw: async () => Buffer.alloc(0), scopes: new Set(), caller: caller ?? null }
  return route.handler(req)
}
