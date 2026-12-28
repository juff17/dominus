import assert from 'node:assert/strict'
import { test } from 'node:test'

import { editOf, followed, isEdited } from './draft-edit.ts'

const v1 = { version: 1, title: 'Retry the webhook', body: 'Once.' }
const v2 = { version: 2, title: 'Retry the webhook', body: 'Three times.' }

test('an unsaved edit survives a newer version from the agent', () => {
  const mine = { ...editOf(v1), body: 'Twice.' }
  const after = followed(mine, v2)
  assert.deepEqual([after.title, after.body, after.base.version], ['Retry the webhook', 'Twice.', 1])
  assert.equal(isEdited(after), true)
})

test('an untouched draft follows the newer version', () => {
  const after = followed(editOf(v1), v2)
  assert.equal(after.body, 'Three times.')
  assert.equal(isEdited(after), false)
})

test('a saved edit becomes the new base, even when saving trimmed it', () => {
  const mine = { ...editOf(v1), title: ' Retry  the webhook', body: 'Three times.\n' }
  const after = followed(mine, v2)
  assert.deepEqual(after, { title: 'Retry the webhook', body: 'Three times.', base: { version: 2, title: 'Retry the webhook', body: 'Three times.' } })
})

test('a re-read of the same version keeps the edit', () => {
  const mine = { ...editOf(v1), title: 'Retry it' }
  assert.equal(followed(mine, { ...v1 }), mine)
})
