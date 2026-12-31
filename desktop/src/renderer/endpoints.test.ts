import assert from 'node:assert/strict'
import { test } from 'node:test'

const calls: unknown[][] = []
Object.assign(globalThis, { window: { dominus: { call: async (...a: unknown[]) => (calls.push(a), { status: 200, type: 'application/json', body: {} }) } } })
const { send, sendWaiting, urlOf } = await import('./endpoints.ts')

test('what is in the path goes there, escaped, and the rest is the query', async () => {
  assert.equal(urlOf('GET /v1/todos'), '/v1/todos')
  assert.equal(urlOf('GET /v1/todos', { done: false }), '/v1/todos?done=false')
  await send('DELETE /v1/todos/{todoId}', { todoId: 'a/b', ifFiling: true })
  assert.equal(urlOf('GET /v1/todos', { done: undefined }), '/v1/todos')
  await send('PATCH /v1/todos/{todoId}', { todoId: 'a1' }, { isDone: true })
  assert.deepEqual(calls.map(c => c.slice(0, 3)), [
    ['DELETE', '/v1/todos/a%2Fb?ifFiling=true', undefined],
    ['PATCH', '/v1/todos/a1', { isDone: true }],
  ])
})

test('a list is repeated in the query, and a call that waits says so after the rest', async () => {
  assert.equal(urlOf('GET /v1/logs/search', { place: ['a/b', 'c'], limit: 5 }), '/v1/logs/search?place=a%2Fb&place=c&limit=5')
  calls.length = 0
  await sendWaiting('POST /v1/logs/chats', {}, { chatId: 'local' })
  await sendWaiting('POST /v1/tickets/refresh', { fresh: false })
  assert.deepEqual(calls.map(c => c[1]), ['/v1/logs/chats?wait=true', '/v1/tickets/refresh?fresh=false&wait=true'])
})

type Needs<F> = F extends (name: never, ...rest: infer R) => unknown ? ([] extends R ? false : true) : never
test('a call without its path or its body doesn’t compile, and one with nothing to give takes nothing', () => {
  const needs: [Needs<typeof send<'DELETE /v1/todos/{todoId}'>>, Needs<typeof send<'POST /v1/todos/{todoId}/retry'>>, Needs<typeof send<'POST /v1/todos'>>, Needs<typeof send<'GET /v1/todos'>>] = [true, true, true, false]
  const nothing: Parameters<typeof send<'POST /v1/todos'>>[1] extends Record<string, never> ? true : false = true
  assert.ok(needs.length && nothing)
})
