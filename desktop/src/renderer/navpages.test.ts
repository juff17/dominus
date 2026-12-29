import assert from 'node:assert/strict'
import { test } from 'node:test'
import { NAV_PAGES, flipped, removedIn } from './navpages.ts'

test('with nothing saved, no page is removed', () => {
  assert.deepEqual(removedIn(null), [])
  assert.deepEqual(removedIn(''), [])
})

test('a removed page is read back, and removing it again puts it back', () => {
  const removed = flipped(flipped([], 'logs'), 'hub')
  assert.deepEqual(removedIn(removed.join(',')), ['hub', 'logs'])
  assert.deepEqual(flipped(removed, 'logs'), ['hub'])
})

test('a page Dominus no longer has, and Settings, can’t be removed by what was saved', () => {
  assert.deepEqual(removedIn('gone,settings,todo'), ['todo'])
  assert.ok(NAV_PAGES.some(p => p.id === 'settings'))
})
