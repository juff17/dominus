import assert from 'node:assert/strict'
import { test } from 'node:test'
import { DEFAULT_FIXES, FIX_PATTERN } from '../../settings/dictation.ts'
import { fixWords, joined } from './words.ts'

test('a word on the fix list comes out corrected, whatever its case', () => {
  assert.equal(fixWords('Restart Dominus USD, then open a new work tree.', DEFAULT_FIXES), 'Restart dominusd, then open a new worktree.')
})

test('a fix matches whole words only, and the longest one first', () => {
  assert.equal(fixWords('homework trees and work trees', ['work tree=worktree', 'work trees=worktrees']), 'homework trees and worktrees')
  assert.equal(fixWords('élan an', ['an=the']), 'élan the')
})

test('a fix is plain text, never a pattern or a replacement code', () => {
  assert.equal(fixWords('a.b axb', ['a.b=$&$1']), '$&$1 axb')
})

test('a fix is not applied to what another fix wrote', () => {
  assert.equal(fixWords('one two', ['one=two', 'two=three']), 'two three')
})

test('every default fix fits the setting, and a broken one is skipped', () => {
  for (const f of DEFAULT_FIXES) assert.match(f, FIX_PATTERN)
  for (const f of ['x', '=x', 'x=', 'a=b=c']) assert.doesNotMatch(f, FIX_PATTERN)
  assert.equal(fixWords('keep x', ['x', '=y']), 'keep x')
})

test('parts are joined with one space', () => {
  assert.equal(joined(' one ', '', 'two'), 'one two')
})
