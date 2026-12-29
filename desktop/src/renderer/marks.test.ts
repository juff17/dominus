import assert from 'node:assert/strict'
import { test } from 'node:test'
import { splitMarks } from './marks.ts'

test('a text is split at its marks, and no word is lost or doubled', () => {
  assert.deepEqual(splitMarks('#318 · ⚠ conflicts'), ['#318 · ', '⚠', 'conflicts'])
  assert.deepEqual(splitMarks('✻ Started a worker'), ['✻', 'Started a worker'])
  assert.deepEqual(splitMarks('lint ✓ · unit ✗'), ['lint ', '✓', '· unit ', '✗'])
  assert.deepEqual(splitMarks('✓\uFE0E passed'), ['✓', 'passed'])
  assert.deepEqual(splitMarks('no mark here'), ['no mark here'])
  assert.deepEqual(splitMarks(''), [])
})
