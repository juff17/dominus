import assert from 'node:assert/strict'
import { test } from 'node:test'
import { copyAsked } from './copyasked.ts'

function copier() {
  const copied: string[] = []
  const said: string[] = []
  return { copied, said, ask: copyAsked(text => copied.push(text), why => said.push(why)) }
}

test('what a program in the terminal copies reaches the clipboard, and asking about or clearing the clipboard is ignored', () => {
  const c = copier()
  assert.equal(c.ask(`c;${Buffer.from('héllo').toString('base64')}`), true)
  assert.equal(c.ask('c;?'), true)
  assert.equal(c.ask('c;'), true)
  assert.equal(c.ask('c;!'), true)
  assert.deepEqual([c.copied, c.said], [['héllo'], []])
})

test('a copy that can’t be read is told to the user, never dropped', () => {
  const c = copier()
  assert.equal(c.ask('c;%%%'), true)
  assert.deepEqual(c.copied, [])
  assert.match(c.said.join(), /^Couldn’t copy: the terminal sent text that can’t be read \(InvalidCharacterError\)$/)
})
