import assert from 'node:assert/strict'
import { test } from 'node:test'

import { shotsLabel, takesPaste, withPasted, withoutPasted } from './approval-look.ts'

test('screenshots say whether approving posts them, because GitHub takes them only with write access', () => {
  for (const kind of ['general', 'comment', 'reply', 'jira']) assert.equal(shotsLabel({ kind, isShownOnly: false }), 'Screenshots it will attach', kind)
  assert.equal(shotsLabel({ kind: 'comment', isShownOnly: true }), 'Screenshots only you see, GitHub takes none from you here')
  assert.equal(shotsLabel({ kind: 'push', isShownOnly: false }), 'Screenshots')
})

test('a pasted picture goes where the cursor was, and removing it takes out each mention of it', () => {
  const body = 'See this. Thanks'
  const pasted = withPasted(body, [9, 9], ['/s/images/comment/image-1.png', '/s/images/comment/image-2.png'])
  assert.equal(pasted, 'See this.\n![](image-1.png)\n![](image-2.png) Thanks', 'on a line of its own')
  assert.equal(withPasted('abcdef', [1, 3], ['/x/a.png']), 'a\n![](a.png)def', 'it replaces the selection')
  assert.equal(withPasted('', [0, 0], ['/x/a.png']), '![](a.png)')
  assert.equal(withoutPasted(pasted, '/s/images/comment/image-1.png'), 'See this.\n![](image-2.png) Thanks')
  assert.equal(withoutPasted('![a](image-1.png) ![b](image-1xpng)', '/x/image-1.png'), ' ![b](image-1xpng)', 'a dot in the name is only a dot')
})

test('only an editable PR comment or reply that GitHub takes pictures for takes a paste', () => {
  const p = { kind: 'comment', isEditable: true, isShownOnly: false, status: 'pending' }
  assert.equal(takesPaste(p), true)
  for (const other of [{ kind: 'jira' }, { kind: 'push' }, { isShownOnly: true }, { isEditable: false }, { status: 'done' }]) assert.equal(takesPaste({ ...p, ...other }), false, JSON.stringify(other))
})
