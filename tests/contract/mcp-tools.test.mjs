import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { test } from 'node:test'
import { parse } from 'yaml'

import { CONF, REPO, failure } from '../harness.mjs'

const { TOOLS } = await import(join(CONF, 'mcp', 'tools.ts'))
const { contract, port } = await import(join(CONF, 'core', 'contract.ts'))
const { BOUND_ROUTES } = await import(join(CONF, 'server', 'auth.ts'))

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
  assert.deepEqual(bad, [], failure('Make each tool’s op match docs/api/openapi.yaml: the same operationId, method and path, with x-scope read, act or propose.', bad))
})

test("the MCP server's token reaches exactly the routes its tools, a wait for a cleared proposal, the logs chat's hook, a watcher's wait and the header script call, and health", () => {
  const called = new Set(TOOLS.filter(t => t.op).map(t => `${t.op.method} ${t.op.path}`))
  assert.deepEqual([...called].filter(r => !BOUND_ROUTES.has(r)), [], 'a tool calls a route the token may not')
  assert.deepEqual([...BOUND_ROUTES].filter(r => !called.has(r)).sort(), ['GET /v1/approval-history', 'GET /v1/health', 'GET /v1/logs/context', 'GET /v1/watchers/{watcherId}/feed', 'POST /v1/mcp/sessions'])
})

test('only the two log tools run without dominusd, and tool names are unique', () => {
  assert.deepEqual(TOOLS.filter(t => !t.op).map(t => t.name).sort(), ['kibana_discover_link', 'log_change_markers'])
  assert.equal(new Set(TOOLS.map(t => t.name)).size, TOOLS.length)
})

test('the plugin connects to the port dominusd opens, on this machine only', () => {
  const { dominus } = JSON.parse(readFileSync(join(REPO, 'plugins', 'dominus', '.claude-plugin', 'plugin.json'), 'utf8')).mcpServers
  const { env, default: usual } = contract.ports.mcp
  assert.equal(dominus.url, `http://127.0.0.1:\${${env}:-${usual}}/mcp`)
  assert.deepEqual([port('mcp', {}), port('mcp', { [env]: '0' }), port('mcp', { [env]: '99999' }), port('mcp', { [env]: 'x' })], [usual, 0, usual, usual])
})
