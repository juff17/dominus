import assert from 'node:assert/strict'
import { test } from 'node:test'

import { shotsLabel } from './approval-look.ts'

test('screenshots say whether approving posts them, because GitHub never gets them', () => {
  const on = (kind: string, forge?: string) => shotsLabel({ kind, pr: forge ? { forge } : null })
  assert.equal(on('general', 'github'), 'Screenshots only you see, GitHub takes text only')
  assert.equal(on('general', 'gitlab'), 'Screenshots it will attach')
  assert.equal(on('jira', 'jira'), 'Screenshots it will attach')
  assert.equal(on('push', 'github'), 'Screenshots')
})
