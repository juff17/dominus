import assert from 'node:assert/strict'
import { test } from 'node:test'
import { agentName } from './roles.ts'

test('a ticket agent is named for its ticket key and title', () => {
  assert.equal(agentName({ key: 'AB-94', title: 'Highlight the parts of a diff' }), 'AB-94: Highlight the parts of a diff')
})

test('a long or multi-line title is folded onto one line and cut to 80 characters', () => {
  const name = agentName({ key: 'AB-98', title: `Label each agent\n  with ${'its ticket '.repeat(12)}` })
  assert.equal(name.length, 80)
  assert.match(name, /^AB-98: Label each agent with its ticket .*…$/)
})
