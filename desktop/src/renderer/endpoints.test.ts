import assert from 'node:assert/strict'
import { test } from 'node:test'

const calls: unknown[][] = []
Object.assign(globalThis, { window: { dominus: { call: async (...a: unknown[]) => (calls.push(a), { status: 200, type: 'application/json', body: {} }) } } })
const { send, urlOf } = await import('./endpoints.ts')

test('what is in the path goes there, escaped, and the rest is the query', async () => {
  assert.equal(urlOf('GET /v1/todos'), '/v1/todos')
  assert.equal(urlOf('GET /v1/todos', { done: false }), '/v1/todos?done=false')
  await send('DELETE /v1/todos/{todoId}', { todoId: 'a/b', ifFiling: true })
  await send('PATCH /v1/todos/{todoId}', { todoId: 'a1' }, { isDone: true })
  assert.deepEqual(calls.map(c => c.slice(0, 3)), [
    ['DELETE', '/v1/todos/a%2Fb?ifFiling=true', undefined],
    ['PATCH', '/v1/todos/a1', { isDone: true }],
  ])
})
