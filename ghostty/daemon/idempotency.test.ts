import assert from 'node:assert/strict'
import { test } from 'node:test'
import { Problem, type Reply } from './http.ts'
import { KEEP_MS, idempotency } from './idempotency.ts'

const call = (over: Partial<{ who: string; method: string; path: string; body: string }> = {}) => {
  const { who = 'Bearer a', method = 'POST', path = '/v1/agents', body = '{"prompt":"x"}' } = over
  return { who, method, path, body: async () => Buffer.from(body) }
}

test('a repeat with the same key gets the first reply, and runs nothing again', async () => {
  let clock = 0
  const once = idempotency(() => clock)
  let runs = 0
  const run = async (): Promise<Reply> => ({ status: 201, json: { id: `agent-${++runs}` } })
  const first = await once('k1', call(), run)
  assert.deepEqual(await once('k1', call(), run), first)
  assert.equal(runs, 1)
  // Another key, path, token or no key at all is another request.
  await once('k2', call(), run)
  await once('k1', call({ path: '/v1/monitors/prs' }), run)
  await once('k1', call({ who: 'Bearer b' }), run)
  await once(undefined, call(), run)
  assert.equal(runs, 5)
  // After an hour it's forgotten.
  clock += KEEP_MS + 1
  await once('k1', call(), run)
  assert.equal(runs, 6)
})

test('a repeat while the first still runs waits for its reply', async () => {
  const once = idempotency()
  let runs = 0
  let finish = (_: Reply) => {}
  const run = () => {
    runs++
    return new Promise<Reply>(r => (finish = r))
  }
  const a = once('k', call(), run)
  const b = once('k', call(), run)
  await new Promise(r => setImmediate(r))
  finish({ status: 202, json: { actionId: 'a1' } })
  assert.deepEqual(await a, await b)
  assert.equal(runs, 1)
})

test('the same key with another body is refused; a bad key too; a failure is not kept', async () => {
  const once = idempotency()
  const run = async (): Promise<Reply> => ({ status: 201, json: {} })
  await once('k', call(), run)
  await assert.rejects(once('k', call({ body: '{"prompt":"y"}' }), run), (e: Problem) => e.status === 422 && e.type === 'idempotency-mismatch')
  await assert.rejects(once('', call(), run), (e: Problem) => e.status === 400)
  await assert.rejects(once('with space', call(), run), (e: Problem) => e.status === 400)
  let runs = 0
  const failing = async (): Promise<Reply> => {
    runs++
    throw new Problem(409, 'changed', 'It changed')
  }
  await assert.rejects(once('f', call(), failing))
  await assert.rejects(once('f', call(), failing))
  assert.equal(runs, 2, 'a thrown problem is tried again')
  const crash = async (): Promise<Reply> => (runs++, { status: 500, json: {} })
  await once('c', call(), crash)
  await new Promise(r => setImmediate(r))
  await once('c', call(), crash)
  assert.equal(runs, 4, 'a 5xx is tried again')
  const refused = async (): Promise<Reply> => (runs++, { status: 200, json: { isOk: false, message: 'Workspace not trusted' } })
  await once('r', call(), refused)
  await new Promise(r => setImmediate(r))
  await once('r', call(), refused)
  assert.equal(runs, 6, 'an action that failed is tried again')
  // A GET never goes through it.
  let gets = 0
  const get = async (): Promise<Reply> => (gets++, { status: 200, json: {} })
  await once('g', call({ method: 'GET' }), get)
  await once('g', call({ method: 'GET' }), get)
  assert.equal(gets, 2)
})
