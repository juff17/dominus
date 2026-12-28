import assert from 'node:assert/strict'
import { test } from 'node:test'
import { refusalOf } from './logs-gate.ts'

const call = (tool_name: string, tool_input: object = {}) => JSON.stringify({ tool_name, tool_input })

test('the gate refuses every tool not on the logs agent’s list, whatever the user’s own settings allow, and whatever it can’t read', () => {
  assert.equal(refusalOf('watcher', 'wait w1', call('Bash', { command: 'wait w1' })), null)
  assert.equal(refusalOf('chat', '', call('Read')), null)
  for (const [role, said] of [
    ['watcher', call('Bash', { command: 'wait w1; id' })],
    ['chat', call('Bash', { command: '' })],
    ['chat', call('Write')],
    [undefined, call('Read')],
    ['chat', 'not json'],
  ] as const)
    assert.notEqual(refusalOf(role, 'wait w1', said), null, `${role} ${said}`)
})
