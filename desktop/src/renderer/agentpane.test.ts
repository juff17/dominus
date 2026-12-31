import assert from 'node:assert/strict'
import { test } from 'node:test'
import { tabAt } from './agentpane.ts'

test('the session tab shows the view picked in Settings, whichever view it was opened with', () => {
  assert.deepEqual([tabAt('chat', 'chat'), tabAt('terminal', 'chat'), tabAt(undefined, 'chat')], ['chat', 'chat', 'chat'])
  assert.deepEqual([tabAt('chat', 'terminal'), tabAt('terminal', 'terminal'), tabAt('gone', 'terminal')], ['terminal', 'terminal', 'terminal'])
})

test('the other tabs stay as they are in both views', () => {
  assert.deepEqual([tabAt('shell', 'chat'), tabAt('changes', 'terminal'), tabAt('diagrams', 'chat')], ['shell', 'changes', 'diagrams'])
})
