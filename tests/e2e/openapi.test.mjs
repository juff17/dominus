import assert from 'node:assert/strict'
import { test } from 'node:test'
import { check, unlisted } from './openapi.mjs'

const named = { type: 'object', properties: { id: { type: 'string' } } }

test('a served field the spec leaves out is named, wherever it sits', () => {
  assert.deepEqual(unlisted(named, { id: 'a' }), [])
  assert.match(unlisted(named, { id: 'a', extra: 1 }).join(), /^\$: extra is served but not in/)
  assert.match(unlisted({ type: 'array', items: named }, [{ id: 'a' }, { extra: 1 }]).join(), /^\$\[1\]: extra/)
})

test('a field any part of a combined schema has is listed, and a free-form object takes any', () => {
  const both = { allOf: [named, { type: 'object', properties: { of: named } }] }
  assert.deepEqual(unlisted(both, { id: 'a', of: { id: 'b' } }), [])
  assert.match(unlisted(both, { of: { extra: 1 } }).join(), /^\$\.of: extra/)
  assert.deepEqual(unlisted({ type: 'object' }, { anything: 1 }), [])
  assert.deepEqual(unlisted({ type: 'object', additionalProperties: { type: 'string' } }, { anything: 'x' }), [])
})

test('a reply is checked for fields its spec leaves out', () => {
  const body = { repos: [], extra: 1 }
  const found = check('GET', '/v1/repos', { status: 200, type: 'application/json', raw: Buffer.from(JSON.stringify(body)), body })
  assert.equal(found.length, 1, found.join('\n'))
  assert.match(found[0], /\$: extra is served but not in/)
})
