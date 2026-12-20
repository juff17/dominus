import assert from 'node:assert/strict'
import { test } from 'node:test'

import { sprintText, typeText } from './draft-names.ts'

const filed = { key: 'ENG-1', url: '', at: 1, attached: 0 }

test('a type shows its name, never its raw id', () => {
  assert.equal(typeText({ fields: { type: '10001' }, filed: { ...filed, type: 'Story' } }), 'Story')
  assert.equal(typeText({ fields: { type: '10001' }, filed }), '—')
  assert.equal(typeText({ fields: { type: 'Bug' }, filed: null }), 'Bug')
  assert.equal(typeText({ fields: {}, filed: null }), '—')
})

test('a sprint that was picked is never called the active one', () => {
  const fields = { sprints: [{ id: '2', name: 'Sprint 2', state: 'active' as const }, { id: '3', name: 'Sprint 3', state: 'future' as const }] }
  assert.deepEqual([undefined, '3', 'backlog', '9'].map(id => sprintText(fields, id)), ['Sprint 2', 'Sprint 3', 'the backlog', 'the sprint you picked'])
  assert.deepEqual([undefined, '3', 'backlog'].map(id => sprintText(null, id)), ['the active sprint', 'the sprint you picked', 'the backlog'])
})
