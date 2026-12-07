// Contract: the Dominus MCP server's tools (backend/mcp/tools.ts) are its one
// allowlist. Each names a dominusd operation that docs/api/openapi.yaml has
// at the same method and path, needing read, act or propose: never approve, admin,
// spawn, local or terminal. Each is a route the MCP server's token may call
// (daemon/auth.ts BOUND_ROUTES), and that list holds nothing the tools don't
// call but health and the snapshot.
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { test } from 'node:test'
import { parse } from 'yaml'

import { CONF, REPO } from '../harness.mjs'

const { TOOLS } = await import(join(CONF, 'mcp', 'tools.ts'))
const { BOUND_ROUTES } = await import(join(CONF, 'daemon', 'auth.ts'))

const METHODS = ['get', 'post', 'put', 'patch', 'delete']
const opsOf = file =>
  Object.entries(parse(readFileSync(join(REPO, file), 'utf8')).paths).flatMap(([path, item]) =>
    METHODS.filter(m => item[m]).map(m => ({ id: item[m].operationId, method: m.toUpperCase(), path, scope: item[m]['x-scope'] })),
  )
const live = opsOf('docs/api/openapi.yaml')
const find = id => live.find(o => o.id === id)

test('every tool calls an operation in the contract, at its method and path, needing read, act or propose', () => {
  const bad = []
  for (const t of TOOLS.filter(t => t.op)) {
    const o = find(t.op.id)
    if (!o) bad.push(`${t.name}: no operation ${t.op.id}`)
    else if (o.method !== t.op.method || o.path !== t.op.path) bad.push(`${t.name}: ${t.op.id} is ${o.method} ${o.path}, not ${t.op.method} ${t.op.path}`)
    else if (!['read', 'act', 'propose'].includes(o.scope)) bad.push(`${t.name}: ${t.op.id} needs ${o.scope}`)
  }
  assert.deepEqual(bad, [])
})

test("the MCP server's token reaches exactly the routes its tools call, health and the snapshot", () => {
  const called = new Set(TOOLS.filter(t => t.op).map(t => `${t.op.method} ${t.op.path}`))
  assert.deepEqual([...called].filter(r => !BOUND_ROUTES.has(r)), [], 'a tool calls a route the token may not')
  assert.deepEqual([...BOUND_ROUTES].filter(r => !called.has(r)).sort(), ['GET /v1/health', 'GET /v1/snapshot'])
})

test('only the two log tools run without dominusd, and tool names are unique', () => {
  assert.deepEqual(TOOLS.filter(t => !t.op).map(t => t.name).sort(), ['kibana_discover_link', 'log_change_markers'])
  assert.equal(new Set(TOOLS.map(t => t.name)).size, TOOLS.length)
})
