import assert from 'node:assert/strict'
import { readdirSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
import { test } from 'node:test'
import { CONF } from '../harness.mjs'
import { APIS } from '../../backend/services/apis.ts'
import { operations } from './openapi.mjs'

test('the spec names every route dominusd serves, and no other', () => {
  const dir = join(CONF, 'daemon')
  const served = new Set()
  for (const f of readdirSync(dir).filter(x => x.endsWith('.ts') && !x.endsWith('.test.ts')))
    for (const m of readFileSync(join(dir, f), 'utf8').matchAll(/route\('(GET|POST|PUT|PATCH|DELETE)', '([^']+)'/g)) served.add(`${m[1]} ${m[2]}`)
  for (const f of readdirSync(dir).filter(x => x.endsWith('.ts') && !x.endsWith('.test.ts')))
    for (const m of readFileSync(join(dir, f), 'utf8').matchAll(/serve\('((?:GET|POST|PUT|PATCH|DELETE) [^']+)'/g)) served.add(m[1])
  served.add('GET /v1/events')
  const specd = new Set(operations.map(o => `${o.method} ${o.path}`))
  assert.deepEqual([...served].filter(r => !specd.has(r)), [], 'served but not in docs/api/openapi.yaml')
  assert.deepEqual([...specd].filter(r => !served.has(r)), [], 'in the spec but not served')
})

test('tokens: every operation names the scope its route declares', () => {
  const declared = new Map()
  for (const f of readdirSync(join(CONF, 'daemon')).filter(f => f.endsWith('.ts') && !f.endsWith('.test.ts'))) {
    for (const m of readFileSync(join(CONF, 'daemon', f), 'utf8').matchAll(/route\('(\w+)', '([^']+)', (?:'(\w+)'|RouteScope\.(\w+))/g)) declared.set(`${m[1]} ${m[2]}`, m[3] ?? m[4].toLowerCase())
  }
  for (const [name, e] of APIS.flatMap(Object.entries)) declared.set(name, e.scope)
  declared.set('GET /v1/events', 'read')
  for (const o of operations) assert.equal(o.op['x-scope'], declared.get(`${o.method} ${o.path}`), `${o.method} ${o.path}`)
  assert.equal(declared.size, operations.length)
})

const SCOPES = {
  'GET /v1/agents/{agentId}/chat': 'read',
  'POST /v1/agents/{agentId}/chat': 'spawn',
  'POST /v1/agents/{agentId}/chat/stop': 'act',
  'GET /v1/agents/{agentId}/chat/ask': 'read',
  'POST /v1/agents/{agentId}/chat/choose': 'approve',
  'POST /v1/agents/{agentId}/chat/answers': 'spawn',
  'GET /v1/agents/{agentId}/commands': 'read',
  'GET /v1/todos': 'read',
  'POST /v1/todos': 'act',
  'PATCH /v1/todos/{todoId}': 'act',
  'DELETE /v1/todos/{todoId}': 'act',
  'POST /v1/todos/file': 'spawn',
  'POST /v1/todos/{todoId}/retry': 'spawn',
  'POST /v1/todos/handoff': 'spawn',
}

test('each endpoint described in an api.ts needs the scope written here by hand, because its spec is made from the same place the server reads', () => {
  assert.deepEqual(Object.fromEntries(APIS.flatMap(Object.entries).map(([name, e]) => [name, e.scope])), SCOPES)
})

test('trusting a repo needs the spawn scope, which no agent’s token has, because it lets the repo’s hooks run', () => {
  for (const [method, path] of [['POST', '/v1/agents'], ['POST', '/v1/untrusted/{repoId}/trust']])
    assert.equal(operations.find(o => o.method === method && o.path === path)?.op['x-scope'], 'spawn', path)
})
