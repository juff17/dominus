import assert from 'node:assert/strict'
import { test } from 'node:test'
import { gaps, table } from './coverage.mjs'

const route = { method: 'POST', path: '/v1/things', op: { responses: { 200: {}, 202: {}, 403: {}, 409: {} } } }
const queued = { method: 'POST', path: '/v1/queue', op: { responses: { 202: {} } } }
const name = 'POST /v1/things'
const said = (status, isOk = true, op = name) => ({ op, status, isOk })

test('a new route with no test for its normal case is a gap, however often it was called', () => {
  assert.deepEqual(gaps([route], [], {}), { normal: [name], errors: [`${name} 403`, `${name} 409`], stale: [] })
  for (const seen of [said(403), said(409), said(200, false), said(202)]) assert.deepEqual(gaps([route], [seen], {}).normal, [name], JSON.stringify(seen))
  assert.deepEqual(gaps([route], [said(200), said(403), said(409)], {}), { normal: [], errors: [], stale: [] })
})

test('202 is the normal case only of a route that has no 200', () => {
  assert.deepEqual(gaps([queued], [said(202, true, 'POST /v1/queue')], {}).normal, [])
})

test('an error that can’t happen is left out until it does', () => {
  const never = { [`${name} 409`]: 'never' }
  assert.deepEqual(gaps([route], [said(200), said(403)], never), { normal: [], errors: [], stale: [] })
  assert.deepEqual(gaps([route], [said(200), said(403), said(409)], never).stale, [`${name} 409`])
})

test('the table gives each operation’s cases and what is left', () => {
  assert.equal(table([route], [said(200), said(403)], {}).split('\n').at(-1), `| ${name} | yes |  | 403 | 409 |`)
})
