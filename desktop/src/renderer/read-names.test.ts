import assert from 'node:assert/strict'
import { test } from 'node:test'
import { readName } from './read-names.ts'

test('a read that failed is named by what it reads, the nearest name first, and by its path when it has none', () => {
  assert.equal(readName('/v1/tickets/drafts'), 'the drafts')
  assert.equal(readName('/v1/tickets/ENG-1'), 'the board')
  assert.equal(readName('/v1/agents/a1/changes?base=main'), 'the changes')
  assert.equal(readName('/v1/other'), '/v1/other')
})
