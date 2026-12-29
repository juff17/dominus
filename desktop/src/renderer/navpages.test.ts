import assert from 'node:assert/strict'
import { test } from 'node:test'
import { NAV_PAGES, choicesIn, flipped, isShown, savedAs } from './navpages.ts'

const offIn = (saved: string | null) => NAV_PAGES.filter(p => !isShown(choicesIn(saved), p.id)).map(p => p.id)

test('with nothing chosen, every page shows but Hub and Sessions', () => {
  assert.deepEqual(offIn(null), ['hub', 'session'])
  assert.deepEqual(offIn(''), ['hub', 'session'])
})

test('only the pages the user flipped are saved, so a new default reaches the rest', () => {
  const saved = savedAs(flipped(flipped({}, 'logs'), 'hub'))
  assert.equal(saved, '+hub,-logs')
  assert.deepEqual(offIn(saved), ['session', 'logs'])
})

test('a page flipped back keeps the user’s choice', () => {
  assert.equal(savedAs(flipped(flipped({}, 'logs'), 'logs')), '+logs')
  assert.equal(savedAs(flipped(flipped({}, 'hub'), 'hub')), '-hub')
})

test('a page Dominus no longer has, and Settings, can’t be turned off by what was saved', () => {
  assert.deepEqual(offIn('-gone,-settings,-todo'), ['hub', 'session', 'todo'])
})
