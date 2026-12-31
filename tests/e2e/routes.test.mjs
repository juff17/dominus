import assert from 'node:assert/strict'
import { readdirSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
import { test } from 'node:test'
import { CONF } from '../harness.mjs'
import { APIS } from '../../backend/daemon/apis.ts'
import { nameOf, operations } from './openapi.mjs'
import { OLD_SCOPES, SCOPES } from './scopes.mjs'

const served = () =>
  ['daemon', 'services'].flatMap(top =>
    readdirSync(join(CONF, top), { recursive: true, encoding: 'utf8' })
      .filter(f => f.endsWith('.ts') && !f.endsWith('.test.ts'))
      .flatMap(f => [...readFileSync(join(CONF, top, f), 'utf8').matchAll(/(?:\bserve|\bserving(?:Raw)?\(\w+\))\(\s*'((?:GET|POST|PUT|PATCH|DELETE) [^']+)'/g)].map(m => m[1])),
  )

test('every endpoint described in an api.ts is served once, and no other', () => {
  const all = served()
  assert.deepEqual(all.filter((name, i) => all.indexOf(name) !== i), [], 'served twice')
  assert.deepEqual([...all, 'GET /v1/events'].sort(), Object.keys(ENDPOINTS).sort())
})

test('the spec names the scope each endpoint needs', () => {
  assert.deepEqual(Object.fromEntries(operations.map(o => [nameOf(o), o.op['x-scope']])), { ...SCOPES, ...OLD_SCOPES })
})

const ENDPOINTS = Object.fromEntries(APIS.flatMap(Object.entries))

test('each endpoint needs the scope written by hand in scopes.mjs, because its spec is made from the same place the server reads', () => {
  assert.deepEqual(Object.fromEntries(Object.entries(ENDPOINTS).map(([name, e]) => [name, e.scope])), { ...SCOPES, ...OLD_SCOPES })
})

test('trusting a repo needs the spawn scope, which no agent’s token has, because it lets the repo’s hooks run', () => {
  for (const [method, path] of [['POST', '/v1/agents'], ['POST', '/v1/untrusted/{repoId}/trust']])
    assert.equal(operations.find(o => o.method === method && o.path === path)?.op['x-scope'], 'spawn', path)
})
