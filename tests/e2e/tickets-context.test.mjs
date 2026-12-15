import assert from 'node:assert/strict'
import { after, before, test } from 'node:test'
import { check, operationOf, operations } from './openapi.mjs'
import { world } from './world.mjs'

let w
let d
const called = new Set()

async function call(method, path, body) {
  const res = await d.call(method, path, body)
  const o = operationOf(method, path)
  if (o) called.add(`${o.method} ${o.path}`)
  assert.deepEqual(check(method, path, res), [], `${method} ${path} answered ${res.status}: ${JSON.stringify(res.body).slice(0, 300)}`)
  return res
}
const get = path => call('GET', path)
const post = (path, body = {}) => call('POST', path, body)

before(async () => {
  w = await world()
  d = await w.dominusd()
})
after(async () => {
  await w?.close()
})

test('tickets: an Add details note reaches the worker prompt, and the context chips answer per role', async () => {
  await call('POST', '/v1/tickets/refresh?wait=true')
  assert.equal((await call('PUT', '/v1/tickets/board?wait=true', { boardId: '42' })).status, 200)
  await call('POST', '/v1/tickets/refresh?wait=true')
  assert.equal((await post('/v1/tickets/ENG-2/agents', { role: 'review', context: 'x'.repeat(2001) })).status, 422)
  const noted = await call('POST', '/v1/tickets/ENG-2/agents?wait=true', { role: 'review', context: 'Skip the v1 export.' })
  assert.equal(noted.body.isOk, true, JSON.stringify(noted.body))
  assert.match(w.calls('claude-calls').findLast(c => c.args[0] === '--bg').args.at(-1), /\nContext from the user:\nSkip the v1 export\.\n/)
  assert.deepEqual((await get('/v1/tickets/ENG-1/context?role=work')).body, { max: 2000, chips: [] })
  assert.equal((await get('/v1/tickets/ENG-1/context?role=boss')).status, 422)
  assert.equal((await get('/v1/tickets/ENG-99/context?role=review')).status, 404)
})

test('every ticket context operation in the spec was called', () => {
  assert.deepEqual(operations.map(o => `${o.method} ${o.path}`).filter(k => /\/v1\/tickets\/\{[^}]+\}\/context/.test(k) && !called.has(k)), [])
})
