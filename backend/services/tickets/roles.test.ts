import assert from 'node:assert/strict'
import { test } from 'node:test'
import { Role } from '../../agents/launch.ts'
import { agentName } from './roles.ts'

test('a ticket agent is named for its ticket key and title, with the role after a reviewer or tester', () => {
  const ticket = { key: 'TB-94', title: 'Highlight the parts of a diff' }
  assert.equal(agentName(ticket, Role.Work), 'TB-94: Highlight the parts of a diff')
  assert.equal(agentName(ticket, Role.Review), 'TB-94: Highlight the parts of a diff (reviewer)')
  assert.equal(agentName(ticket, Role.Test), 'TB-94: Highlight the parts of a diff (tester)')
})

test('a long or multi-line title is folded onto one line and cut to 80 characters, keeping the role', () => {
  const ticket = { key: 'TB-98', title: `Label each agent\n  with ${'its ticket '.repeat(12)}` }
  const name = agentName(ticket, Role.Review)
  assert.equal(name.length, 80)
  assert.match(name, /^TB-98: Label each agent with its ticket .*… \(reviewer\)$/)
})
