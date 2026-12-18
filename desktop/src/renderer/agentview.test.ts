import assert from 'node:assert/strict'
import { test } from 'node:test'
import { isAgentView } from './agentview.ts'

test('the agent view title is spotted, with or without sessions waiting', () => {
  assert.equal(isAgentView('claude agents'), true)
  assert.equal(isAgentView('2 awaiting input · claude agents'), true)
  assert.equal(isAgentView(' claude agents \n'), true)
})

test('a session title is not the agent view', () => {
  assert.equal(isAgentView('✳ local logs'), false)
  assert.equal(isAgentView('ask about claude agents in the logs'), false)
  assert.equal(isAgentView(''), false)
})
