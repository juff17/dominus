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

test('a tighter limit on what it sends breaks it, a looser one doesn’t', () => {
  const body = (name: z.ZodType) => add({ body: z.object({ name }) })
  const from = (was: z.ZodType, now: z.ZodType) => against(body(now), body(was))
  const at = 'POST /v1/things: body.name has a tighter'
  assert.deepEqual(from(z.string().max(80), z.string().max(40)), [`${at} maxLength, 40`])
  assert.deepEqual(from(z.string(), z.string().max(40)), [`${at} maxLength, 40`])
  assert.deepEqual(from(z.string(), z.string().min(1)), [`${at} minLength, 1`])
  assert.deepEqual(from(z.string(), z.string().regex(/^a/)), [`${at} pattern, ^a`])
  assert.deepEqual(from(z.number().min(1).max(9), z.number().min(2).max(8)), [`${at} maximum, 8`, `${at} minimum, 2`])
  assert.deepEqual(from(z.array(z.string()), z.array(z.string()).min(1).max(5)), [`${at} maxItems, 5`, `${at} minItems, 1`])
  assert.deepEqual(from(z.string().min(2).max(40).regex(/^a/), z.string().max(80)), [])
  assert.deepEqual(against(list(Thing.extend({ id: z.string().max(5) }))), [], 'a shorter answer is no break')
})

test('a map whose values change, and a field that had no type and gets one, break it', () => {
  const body = (name: z.ZodType) => add({ body: z.object({ name }) })
  assert.deepEqual(against(body(z.record(z.string(), z.number())), body(z.record(z.string(), z.string()))), ['POST /v1/things: body.name.* was string and is number'])
  assert.deepEqual(against(body(z.string()), body(z.unknown())), ['POST /v1/things: body.name was any and is string'])
  const answers = (counts: z.ZodType) => list(Thing.extend({ counts }))
  const at = 'GET /v1/things: 200.things[].counts'
  assert.deepEqual(against(answers(z.record(z.string(), z.string())), answers(z.record(z.string(), z.number()))), [`${at}.* was number and is string`])
  assert.deepEqual(against(answers(z.object({ a: z.number() })), answers(z.record(z.string(), z.number()))), [`${at} no longer has a value for each name`])
  assert.deepEqual(against(answers(z.unknown()), answers(z.string())), [`${at} was string and is any`])
})

test('a reply that loses its body or changes its kind breaks it, and so does a header it must now send', () => {
  const reply = (r: Endpoint['replies'][number]): Api => ({ 'GET /v1/things': { ...LIST, replies: { 200: r } } })
  const picture = reply({ says: 'It', types: ['image/png'] })
  assert.deepEqual(against(reply({ says: 'Nothing' }), reply({ says: 'All', schema: Thing })), ['GET /v1/things: 200 has no body any more'])
  assert.deepEqual(against(picture, reply({ says: 'All', schema: Thing })), ['GET /v1/things: 200 is no longer application/json'])
  const spec = (required: boolean) => ({ paths: { '/v1/things': { get: { parameters: [{ in: 'header', name: 'Dominus-Caller', required, schema: { type: 'integer' } }], responses: {} } } } })
  assert.deepEqual(breaking(spec(false), spec(true)), ['GET /v1/things: header Dominus-Caller must be sent'])
  assert.deepEqual(breaking(spec(true), spec(false)), [])
})
