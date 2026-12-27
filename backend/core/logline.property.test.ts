import assert from 'node:assert/strict'

import { fc, holds } from '../../tests/property.ts'
import { format } from './log.ts'
import { fieldsOf, matches, parseFields, parseQuery } from './logline.ts'

const line = (text: string) => ({ text, level: 'info' as const, pod: 'api-1', short: 'api', container: 'api' })
const ascii = fc.string({ unit: 'grapheme-ascii', maxLength: 30 })
const key = fc.string({ unit: fc.constantFrom('a', 'b', 'Z', '_'), minLength: 1, maxLength: 5 })
const value = fc.oneof(fc.string({ unit: fc.constantFrom('a', ' ', '\n', '\r', '"', '{', '}', '=', 'é', '🙂') }), fc.integer(), fc.boolean(), fc.constant(null))

holds('a line our own logger writes is one line, and its fields read back as they were', fc.property(fc.dictionary(key, value), fields => {
  const text = format('info', 'tray', 'approval ran', fields)
  assert.ok(!text.includes('\n'))
  assert.deepEqual({ ...fieldsOf({ text }) }, { ...fields })
}))

holds('any text can be read for fields', fc.property(fc.oneof(ascii, fc.json(), fc.string()), text => void parseFields(text)))

holds('searching for any part of a line in quotes finds that line, and leaving it out hides it', fc.property(ascii, ascii, ascii, (before, part, after) => {
  fc.pre(part !== '')
  const quoted = `"${part.replace(/["\\]/g, '\\$&')}"`
  const whole = line(before + part + after)
  assert.equal(matches(whole, parseQuery(quoted)), true)
  assert.equal(matches(whole, parseQuery(`-${quoted}`)), false)
}))
