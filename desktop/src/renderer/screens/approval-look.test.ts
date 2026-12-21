import assert from 'node:assert/strict'
import { test } from 'node:test'

import { shotsLabel } from './approval-look.ts'

test('screenshots say whether approving posts them, because GitHub takes them only with write access', () => {
  for (const kind of ['general', 'comment', 'reply', 'jira']) assert.equal(shotsLabel({ kind, isShownOnly: false }), 'Screenshots it will attach', kind)
  assert.equal(shotsLabel({ kind: 'comment', isShownOnly: true }), 'Screenshots only you see, GitHub takes none from you here')
  assert.equal(shotsLabel({ kind: 'push', isShownOnly: false }), 'Screenshots')
})
