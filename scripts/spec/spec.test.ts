import assert from 'node:assert/strict'
import { test } from 'node:test'
import { parse } from 'yaml'
import { z } from 'zod'
import { ACCEPTED, type Api, RESULT, flag } from '../../backend/services/endpoint.ts'
import { withApis } from './spec.ts'

const Thing = z.object({ id: z.string(), size: z.number().nullable() }).meta({ id: 'Thing' })
const API: Api = {
  'GET /v1/things': { id: 'listThings', scope: 'read', tag: 'Things', summary: 'All', query: z.object({ old: flag(true).describe('Old ones too') }), replies: { 200: { says: 'The things', schema: z.object({ things: z.array(Thing) }) } } },
  'POST /v1/things/{thingId}/run': { id: 'runThing', scope: 'spawn', tag: 'Things', summary: 'Run it', params: { thingId: 'Its id' }, body: z.object({ name: z.string() }), replies: { 200: RESULT, 202: ACCEPTED }, refuses: [404] },
}
const HAND = `paths:
  /v1/kept:
    get: { summary: By hand }

  /v1/things:
    get: { summary: Old }

  /v1/things/{thingId}/run:
components:
  schemas:
    Kept: { type: string }

    Thing:
      type: string

    Zebra: { type: string }
`

test('the endpoints take the place of their old text, and the rest stays as it was written', () => {
  const text = withApis(HAND, [API])
  const spec = parse(text)
  assert.ok(text.startsWith('paths:\n  /v1/kept:\n    get: { summary: By hand }\n\n  /v1/things:\n'))
  assert.deepEqual([spec.components.schemas.Kept, spec.components.schemas.Zebra], [{ type: 'string' }, { type: 'string' }])
  assert.deepEqual(spec.components.schemas.Thing, { type: 'object', properties: { id: { type: 'string' }, size: { type: ['number', 'null'] } }, required: ['id', 'size'], additionalProperties: false })
  const { get } = spec.paths['/v1/things']
  assert.deepEqual([get.operationId, get['x-scope'], Object.keys(get.responses)], ['listThings', 'read', ['200', '401', '403', '422']])
  assert.deepEqual(get.parameters, [{ in: 'query', name: 'old', description: 'Old ones too', schema: { type: 'boolean', default: true } }])
  assert.deepEqual(get.responses['200'].content['application/json'].schema.properties.things.items, { $ref: '#/components/schemas/Thing' })
  assert.equal(withApis(text, [API]), text, 'a second run changes nothing')
})

test('a write names its path, its body and every way it can be refused', () => {
  const { post } = parse(withApis(HAND, [API])).paths['/v1/things/{thingId}/run']
  assert.deepEqual(post.parameters, [{ in: 'path', name: 'thingId', required: true, description: 'Its id', schema: { type: 'string' } }, { $ref: '#/components/parameters/Wait' }])
  assert.deepEqual(post.requestBody.content['application/json'].schema, { type: 'object', properties: { name: { type: 'string' } }, required: ['name'] })
  assert.deepEqual(Object.keys(post.responses), ['200', '202', '400', '401', '403', '404', '413', '422'])
})

const one = (id: string, schema: z.ZodType, query?: z.ZodObject): Api => ({ 'GET /v1/things': { id: 'listThings', scope: 'read', tag: 'Things', summary: 'All', ...(query ? { query } : {}), replies: { 200: { says: `Those of ${id}`, schema } } } })

test('a short schema sits beside its neighbors, and one named like a shared response leaves that alone', () => {
  const hand = `paths:\n  /v1/things:\n\ncomponents:\n  responses:\n    Size: { description: Shared }\n\n  schemas:\n    Kept: { type: string }\n\n    Size:\n`
  const { components } = parse(withApis(hand, [one('Size', z.object({ size: z.enum(['s', 'm']).meta({ id: 'Size' }) }))]))
  assert.deepEqual(components, { responses: { Size: { description: 'Shared' } }, schemas: { Kept: { type: 'string' }, Size: { type: 'string', enum: ['s', 'm'] } } })
})

test('a query value that must be given says so', () => {
  const { get } = parse(withApis(HAND, [one('x', z.string(), z.object({ q: z.string(), old: flag(true) }))])).paths['/v1/things']
  assert.deepEqual(get.parameters.map((p: { name: string; required?: boolean }) => [p.name, p.required]), [['q', true], ['old', undefined]])
})

test('a description of several paragraphs is still replaced whole the next time', () => {
  const api = one('x', z.string().describe('First.\n\nSecond: # {more} \\ $&'))
  const text = withApis(HAND, [api])
  assert.equal(withApis(text, [api]), text)
  assert.equal(parse(text).paths['/v1/things'].get.responses['200'].content['application/json'].schema.description, 'First.\n\nSecond: # {more} \\ $&')
})

test('a method still written by hand on the same path is never dropped', () => {
  assert.throws(() => withApis('paths:\n  /v1/things:\n    get: { summary: Old }\n    delete:\n      summary: By hand\n', [one('x', z.string())]), /\/v1\/things still has delete written by hand/)
})

test('an endpoint with no place in the spec says what to add', () => {
  assert.throws(() => withApis('paths:\n  /v1/things:\n', [API]), /has no \/v1\/things\/\{thingId\}\/run\. Add an empty/)
})
