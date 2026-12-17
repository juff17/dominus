import assert from 'node:assert/strict'
import { readdirSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
import { test } from 'node:test'
import { CONF } from '../harness.mjs'
import { operations } from './openapi.mjs'

test('the spec names every route dominusd serves, and no other', () => {
  const dir = join(CONF, 'daemon')
  const served = new Set()
  for (const f of readdirSync(dir).filter(x => x.endsWith('.ts') && !x.endsWith('.test.ts')))
    for (const m of readFileSync(join(dir, f), 'utf8').matchAll(/route\('(GET|POST|PUT|PATCH|DELETE)', '([^']+)'/g)) served.add(`${m[1]} ${m[2]}`)
  served.add('GET /v1/events')
  const specd = new Set(operations.map(o => `${o.method} ${o.path}`))
  assert.deepEqual([...served].filter(r => !specd.has(r)), [], 'served but not in docs/api/openapi.yaml')
  assert.deepEqual([...specd].filter(r => !served.has(r)), [], 'in the spec but not served')
})
