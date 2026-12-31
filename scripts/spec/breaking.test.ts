import assert from 'node:assert/strict'
import { test } from 'node:test'
import * as z from 'zod'
import type { Api, Endpoint } from '../../backend/server/endpoint.ts'
import { breaking } from './breaking.ts'
import { type Head, specOf } from './spec.ts'

const HEAD: Head = { openapi: '3.1.0', components: { schemas: {} } }
const Thing = z.object({ id: z.string(), size: z.number().nullable(), kind: z.enum(['a', 'b']).optional() })
const LIST = { id: 'listThings', scope: 'read', tag: 'Things', summary: 'All', replies: { 200: { says: 'All', schema: z.object({ things: z.array(Thing) }) } } } satisfies Endpoint
const ADD = { id: 'addThing', scope: 'act', tag: 'Things', summary: 'Add', body: z.object({ name: z.string(), kind: z.enum(['a', 'b']).optional() }), replies: { 201: { says: 'Added', schema: Thing } } } satisfies Endpoint
const WAS: Api = { 'GET /v1/things': LIST, 'POST /v1/things': ADD }
const against = (now: Api, was = WAS) => breaking(specOf(HEAD, [was]), specOf(HEAD, [now]))
const list = (thing: z.ZodType): Api => ({ ...WAS, 'GET /v1/things': { ...LIST, replies: { 200: { says: 'All', schema: z.object({ things: z.array(thing) }) } } } })
const add = (more: Partial<Endpoint>): Api => ({ ...WAS, 'POST /v1/things': { ...ADD, ...more } })

test('what an older app doesn’t notice breaks nothing: more to read, more it may send, new addresses', () => {
  assert.deepEqual(against(WAS), [])
  assert.deepEqual(against({ ...list(Thing.extend({ color: z.string() })), 'GET /v1/others': { ...LIST, id: 'others' } }), [])
  assert.deepEqual(against(add({ body: ADD.body.extend({ color: z.string().optional() }) })), [])
  assert.deepEqual(against(add({ body: z.object({ name: z.union([z.string(), z.number()]), kind: z.enum(['a', 'b', 'c']).optional() }) })), [])
})

test('an address that went, or one of its good answers, breaks an older app', () => {
  assert.deepEqual(against({ 'GET /v1/things': LIST }), ['POST /v1/things is gone'])
  assert.deepEqual(against(add({ replies: { 200: { says: 'Added', schema: Thing } } })), ['POST /v1/things: no longer answers 201'])
})

test('a field it reads that may be missing, changed its type or became null breaks it, however deep', () => {
  const at = 'GET /v1/things: 200.things[]'
  assert.deepEqual(against(list(Thing.omit({ id: true }))), [`${at}.id may be missing`])
  assert.deepEqual(against(list(Thing.extend({ id: z.string().optional() }))), [`${at}.id may be missing`])
  assert.deepEqual(against(list(Thing.extend({ id: z.number() }))), [`${at}.id was string and is number`])
  assert.deepEqual(against(list(Thing.extend({ id: z.string().nullable() }))), [`${at}.id was string and is null`])
  assert.deepEqual(against(list(Thing.extend({ size: z.number() }))), [], 'never null any more is fine')
})

test('something new it must send, or a value no longer taken, breaks it', () => {
  assert.deepEqual(against(add({ body: ADD.body.extend({ color: z.string() }) })), ['POST /v1/things: body.color must be sent'])
  assert.deepEqual(against(add({ body: z.object({ name: z.string(), kind: z.enum(['a']).optional() }) })), ['POST /v1/things: body.kind no longer takes b'])
  assert.deepEqual(against(add({ body: z.strictObject({ name: z.string() }) })), ['POST /v1/things: body.kind is no longer taken'])
  assert.deepEqual(against(add({ query: z.object({ q: z.string() }) })), ['POST /v1/things: ?q must be sent'])
})
