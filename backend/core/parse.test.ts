import assert from 'node:assert/strict'
import { test } from 'node:test'

import { decodePart, parseJson } from './parse.ts'

test('text that can’t be read comes back with its error, not as an empty answer', () => {
  assert.deepEqual(parseJson('{"a":1}'), { ok: true, value: { a: 1 } })
  assert.deepEqual(parseJson('null'), { ok: true, value: null })
  assert.deepEqual(decodePart('a%2Fb'), { ok: true, value: 'a/b' })
  const json = parseJson('{')
  const part = decodePart('%E0')
  assert.ok(!json.ok && json.err instanceof SyntaxError)
  assert.ok(!part.ok && part.err instanceof URIError)
})
