import assert from 'node:assert/strict'
import { test } from 'node:test'
import { z } from 'zod'
import { type Api, filled, flag, image } from './endpoint.ts'
import { Problem, type Request } from './http.ts'
import { serving } from './serve.ts'

const API = {
  'POST /v1/things/{thingId}': {
    id: 'changeThing', scope: 'act', tag: 'Things', summary: 'Change a thing',
    query: z.object({ quick: flag(false) }),
    body: z.object({ name: filled, size: z.int().min(1).max(9).optional(), kind: z.enum(['a', 'b']).nullable().optional(), on: z.boolean().optional(), images: z.array(image).optional() }),
    replies: { 200: { says: 'Changed', schema: z.object({ name: z.string(), quick: z.boolean() }) } },
  },
} as const satisfies Api

let got: unknown
const route = serving(API)('POST /v1/things/{thingId}', ({ body, query, answer }) => {
  got = body
  return answer(200, { name: body.name, quick: query.quick })
})
const ask = async (body: unknown, query = '') => {
  got = undefined
  return route.handler({ params: { thingId: 't1' }, query: new URLSearchParams(query), body: async () => body } as unknown as Request)
}
const refusal = async (body: unknown, query = ''): Promise<[status: number, type: string, title: string, errors: string[]]> => {
  try {
    await ask(body, query)
  } catch (err) {
    assert.ok(err instanceof Problem)
    return [err.status, err.type, err.message, err.errors.map(e => `${e.field}: ${e.message}`)]
  }
  return assert.fail('not refused')
}

test('an endpoint is served at its method and path, with its scope', () => {
  assert.deepEqual([route.method, route.path, route.scope], ['POST', '/v1/things/{thingId}', 'act'])
})

test('the handler gets checked fields: null is left out unless the field takes it, and unknown ones go', async () => {
  assert.deepEqual(await ask({ name: 'x', size: null, kind: null, more: 1, gone: null }, 'quick=true'), { status: 200, json: { name: 'x', quick: true } })
  assert.deepEqual(got, { name: 'x', kind: null })
})

test('a query value given twice counts once, the first', async () => {
  assert.deepEqual(await ask({ name: 'x' }, 'quick=true&quick=false'), { status: 200, json: { name: 'x', quick: true } })
})

test('a refusal names every field that is wrong, in plain words', async () => {
  assert.deepEqual(await refusal({}), [422, 'invalid', 'name is required', ['name: name is required']])
  assert.deepEqual(await refusal({ name: ' ', size: 1.5, kind: 'c', on: 'yes' }), [
    422, 'invalid', 'name must not be empty',
    ['name: name must not be empty', 'size: size must be a whole number', 'kind: kind must be one of a, b', 'on: on must be true or false'],
  ])
  assert.deepEqual((await refusal({ name: 'x', size: 0 }))[3], ['size: size must be 1 or more'])
  assert.deepEqual((await refusal({ name: 'x', size: 10 }))[3], ['size: size must be 9 at most'])
  assert.deepEqual((await refusal({ name: 'x', images: [{ n: 1, path: 'a' }, { n: 2 }] }))[3], ['images[1].path: images[1].path is required'])
  assert.deepEqual((await refusal({ name: 'x' }, 'quick=1'))[3], ['quick: quick must be true or false'])
  assert.deepEqual((await refusal(['x'])).slice(0, 2), [400, 'bad-body'])
  assert.equal((await refusal({ name: 'x', images: Array(500).fill(0) }))[3].length, 10, 'only the first ten')
})

const KINDS = {
  'POST /v1/kinds': {
    id: 'addKind', scope: 'act', tag: 'Things', summary: 'Add one of two kinds',
    body: z.discriminatedUnion('kind', [z.object({ kind: z.literal('a'), name: filled.optional() }), z.strictObject({ kind: z.literal('b'), at: z.object({ line: z.number().optional() }).optional() })]),
    replies: { 200: { says: 'Added', schema: z.unknown() } },
  },
} as const satisfies Api

test('null counts as left out in a body of several kinds and in what it holds, and a wrong field is still named', async () => {
  const kinds = serving(KINDS)('POST /v1/kinds', ({ body, answer }) => answer(200, body))
  const sent = async (body: unknown) => {
    try {
      const reply = await kinds.handler({ params: {}, query: new URLSearchParams(), body: async () => body } as unknown as Request)
      return 'json' in reply && reply.json
    } catch (err) {
      assert.ok(err instanceof Problem)
      return err.errors.map(e => `${e.field}: ${e.message}`)
    }
  }
  assert.deepEqual(await sent({ kind: 'a', name: null }), { kind: 'a' })
  assert.deepEqual(await sent({ kind: 'b', at: { line: null } }), { kind: 'b', at: {} })
  assert.deepEqual(await sent({ kind: 'b', name: 'x' }), ['name: name is not a field here'])
  assert.deepEqual(await sent({ kind: 'c' }), ['kind: kind must be one of a, b'])
  assert.deepEqual(await sent({}), ['kind: kind is required'])
})

const EXACT = {
  'DELETE /v1/exact': {
    id: 'clear', scope: 'act', tag: 'Things', summary: 'Clear one or all', isExact: true,
    query: z.strictObject({ quick: flag(false) }), body: z.strictObject({ id: filled.optional() }), replies: { 200: { says: 'Cleared', schema: z.unknown() } },
  },
} as const satisfies Api

test('where a lost field would widen what is hit, a null or unknown one is refused, in the body and the query', async () => {
  const exact = serving(EXACT)('DELETE /v1/exact', ({ body, query, answer }) => answer(200, { ...body, ...query }))
  const sent = async (body: unknown, query = '') => {
    try {
      const reply = await exact.handler({ params: {}, query: new URLSearchParams(query), body: async () => body } as unknown as Request)
      return 'json' in reply && reply.json
    } catch (err) {
      assert.ok(err instanceof Problem)
      return err.errors.map(e => e.message)
    }
  }
  assert.deepEqual(await sent({ id: 'a' }, 'quick=true&wait=true'), { id: 'a', quick: true })
  assert.deepEqual(await sent({}), { quick: false })
  assert.deepEqual(await sent({ id: null }), ['id must be a string'])
  assert.deepEqual(await sent({ ID: 'a' }), ['ID is not a field here'])
  assert.deepEqual(await sent({ id: 'a' }, 'quik=true'), ['quik is not a field here'])
})

const ASKS = { 'POST /v1/asks': { id: 'ask', scope: 'propose', tag: 'Things', summary: 'Ask', body: z.object({ name: filled }), replies: { 204: { says: 'Asked' } } } } as const satisfies Api
test('what an agent asks needs an agent, said before its body is read', async () => {
  const asks = serving(ASKS)('POST /v1/asks', () => ({ status: 204, empty: true }))
  await assert.rejects(async () => asks.handler({ params: {}, query: new URLSearchParams(), body: async () => ({}), caller: null } as unknown as Request), (err: Problem) => err.status === 403 && err.type === 'unknown-caller')
})

const FAILS = { 'POST /v1/fails': { id: 'fail', scope: 'act', tag: 'Things', summary: 'Fail', replies: { 200: { says: 'Done', ref: 'Result' } }, failsWith: 409 } } as const satisfies Api
test('a failed action has an error status on a newer address, and its old shape when an old address asks', async () => {
  const fails = serving(FAILS)('POST /v1/fails', ({ answer }) => answer(200, { isOk: false, message: 'It moved' }))
  const ask = (isOldAddress: boolean) => fails.handler({ params: {}, query: new URLSearchParams(), body: async () => ({}), isOldAddress } as unknown as Request)
  await assert.rejects(async () => ask(false), (err: Problem) => err.status === 409 && err.type === 'action-failed' && err.message === 'It moved')
  assert.deepEqual(await ask(true), { status: 200, json: { isOk: false, message: 'It moved' } })
})
