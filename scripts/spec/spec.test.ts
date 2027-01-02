import assert from 'node:assert/strict'
import { test } from 'node:test'
import { parse } from 'yaml'
import * as z from 'zod'
import { ACCEPTED, type Api, RESULT, flag } from '../../backend/server/endpoint.ts'
import { type Head, specOf, yamlOf } from './spec.ts'

const Thing = z.object({ id: z.string(), size: z.number().nullable() }).meta({ id: 'Thing' })
const API: Api = {
  'GET /v1/things': { id: 'listThings', scope: 'read', tag: 'Things', summary: 'All', dependsOn: ['todos'], query: z.object({ old: flag(true).describe('Old ones too') }), replies: { 200: { says: 'The things', schema: z.object({ things: z.array(Thing) }) } } },
  'POST /v1/things/{thingId}/run': { id: 'runThing', scope: 'spawn', tag: 'Things', summary: 'Run it', params: { thingId: 'Its id' }, body: z.object({ name: z.string() }), replies: { 200: RESULT, 202: ACCEPTED }, refuses: [404] },
}
const HEAD: Head = { openapi: '3.1.0', components: { responses: { Problem: { description: 'Why' } }, schemas: { Kept: { type: 'string' } } } }
const written = (...apis: Api[]) => parse(yamlOf(specOf(HEAD, apis)))
const one = (more: Partial<Api[string]>, name = 'GET /v1/things'): Api => ({ [name]: { id: 'listThings', scope: 'read', tag: 'Things', summary: 'All', replies: { 200: { says: 'Fine' } }, ...more } })

test('the spec holds the shared head and every endpoint, with the shapes they name', () => {
  const spec = written(API)
  assert.deepEqual([spec.openapi, spec.components.responses, spec.components.schemas.Kept], ['3.1.0', { Problem: { description: 'Why' } }, { type: 'string' }])
  assert.deepEqual(spec.components.schemas.Thing, { type: 'object', properties: { id: { type: 'string' }, size: { type: ['number', 'null'] } }, required: ['id', 'size'], additionalProperties: false })
  const { get } = spec.paths['/v1/things']
  assert.deepEqual([get.operationId, get['x-scope'], get['x-depends-on'], Object.keys(get.responses)], ['listThings', 'read', ['todos'], ['200', '401', '403', '422']])
  assert.deepEqual(get.parameters, [{ in: 'query', name: 'old', description: 'Old ones too', schema: { type: 'boolean', default: true } }])
  assert.deepEqual(get.responses['200'].content['application/json'].schema.properties.things.items, { $ref: '#/components/schemas/Thing' })
})

test('a write names its path, its body and every way it can be refused', () => {
  const { post } = written(API).paths['/v1/things/{thingId}/run']
  assert.deepEqual(post.parameters, [{ in: 'path', name: 'thingId', required: true, description: 'Its id', schema: { type: 'string' } }, { $ref: '#/components/parameters/Wait' }])
  assert.deepEqual(post.requestBody, { required: true, content: { 'application/json': { schema: { type: 'object', properties: { name: { type: 'string' } }, required: ['name'] } } } })
  assert.deepEqual(Object.keys(post.responses), ['200', '202', '400', '401', '403', '404', '413', '422'])
})

test('a body that may be left out says so, and a query value that must be given too', () => {
  const { get } = written(one({ query: z.object({ q: z.string(), old: flag(true) }) })).paths['/v1/things']
  assert.deepEqual(get.parameters.map((p: { name: string; required?: boolean }) => [p.name, p.required]), [['q', true], ['old', undefined]])
  const { put } = written(one({ body: z.object({ only: z.string().optional() }) }, 'PUT /v1/things')).paths['/v1/things']
  assert.equal(put.requestBody.required, false)
})

test('a shape both sent and answered says what may be sent: unknown fields are ignored, not refused', () => {
  const sends = one({ body: z.object({ thing: Thing }) }, 'PUT /v1/things')
  const answers = one({ replies: { 200: { says: 'The thing', schema: z.object({ thing: Thing }) } } })
  for (const apis of [[sends, answers], [answers, sends]]) assert.equal(written(...apis).components.schemas.Thing.additionalProperties, undefined)
  assert.equal(written(answers).components.schemas.Thing.additionalProperties, false)
})

test('a pattern with a flag is refused, because the spec would hold it without the flag and say something else', () => {
  const taking = (host: z.ZodType) => one({ query: z.object({ host }) })
  assert.throws(() => written(taking(z.string().regex(/^[a-z]+$/i))), /\^\[a-z\]\+\$\/i has a flag/)
  assert.equal(written(taking(z.string().regex(/^[A-Za-z]+$/))).paths['/v1/things'].get.parameters[0].schema.pattern, '^[A-Za-z]+$')
})

test('an old address is marked, and names the one to use', () => {
  const { get } = written(one({ useInstead: 'GET /v1/others' })).paths['/v1/things']
  assert.equal(get.deprecated, true)
  assert.match(get.description, /`GET \/v1\/others`/)
})

test('an open endpoint needs no token, and a picture is bytes of the types it names', () => {
  const { get } = written(one({ scope: 'public', replies: { 200: { says: 'The picture', types: ['image/png'] } } })).paths['/v1/things']
  assert.deepEqual([get.security, Object.keys(get.responses), get.responses['200'].content], [[], ['200'], { 'image/png': { schema: { type: 'string', format: 'binary' } } }])
})

test('an address the MCP server may call takes the agent it calls for', () => {
  const { get } = written(one({}, 'GET /v1/todos')).paths['/v1/todos']
  assert.deepEqual(get.parameters, [{ $ref: '#/components/parameters/Caller' }])
})

test('one address described twice is an error', () => {
  assert.throws(() => specOf(HEAD, [one({}), one({})]), /Two api\.ts files describe GET \/v1\/things/)
})
