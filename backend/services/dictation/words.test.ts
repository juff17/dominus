import assert from 'node:assert/strict'
import { test } from 'node:test'
import { REPLACEMENT, STANDARD_WORDS } from '../../settings/dictation.ts'
import { joined, replaceWords, splitAfter, withSkipped } from './words.ts'

test('a word on the list comes out replaced, whatever its case', () => {
  assert.equal(replaceWords('Restart Dominus USD, then open a new work tree.', STANDARD_WORDS), 'Restart dominusd, then open a new worktree.')
})

test('a rule never touches a longer word that holds it', () => {
  assert.equal(replaceWords('clawing at a claw, clawed', ['claw=Claude']), 'clawing at a Claude, clawed')
})

test('a rule matches whole words only, and the longest one first', () => {
  assert.equal(replaceWords('homework trees and work trees', ['work tree=worktree', 'work trees=worktrees']), 'homework trees and worktrees')
  assert.equal(replaceWords('élan an', ['an=the']), 'élan the')
})

test('a rule is plain text, never a pattern or a replacement code', () => {
  assert.equal(replaceWords('a.b axb', ['a.b=$&$1']), '$&$1 axb')
})

test('a rule is not applied to what another rule wrote', () => {
  assert.equal(replaceWords('one two', ['one=two', 'two=three']), 'two three')
})

test('every standard word fits the setting, and a broken one is skipped', () => {
  for (const f of STANDARD_WORDS) assert.match(f, REPLACEMENT)
  for (const f of ['x', '=x', 'x=', 'a=b=c']) assert.doesNotMatch(f, REPLACEMENT)
  assert.equal(replaceWords('keep x', ['x', '=y']), 'keep x')
})

test('parts are joined with one space', () => {
  assert.equal(joined(' one ', '', 'two'), 'one two')
})

test('words the engine skips the second time stay, and the ones after them still land', () => {
  const before = 'Look at the settings page and tell me why'
  assert.equal(withSkipped(before, 'Look at the why it fails'), 'Look at the settings page and tell me why it fails')
  assert.equal(withSkipped(before, 'Look at the'), before)
  assert.equal(withSkipped(before, ''), before)
})

test('a newer guess still corrects words, case and punctuation, and drops a word or two', () => {
  assert.equal(withSkipped('look at teh settings', 'Look at the settings, please'), 'Look at the settings, please')
  assert.equal(withSkipped('I want to to save', 'I want to save it'), 'I want to save it')
  assert.equal(withSkipped('', 'hello there'), 'hello there')
})

test('text splits after the last word it shares with its start', () => {
  assert.deepEqual(splitAfter('Fix the save. Then look at it', 'Fix the safe, then'), ['Fix the save. Then', 'look at it'])
  assert.deepEqual(splitAfter('one two', ''), ['', 'one two'])
})
