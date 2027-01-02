import assert from 'node:assert/strict'
import { test } from 'node:test'
import { type Turn, askedOf, waitTurn } from './turn.ts'

test('the command and its folder are read from each coding agent’s own event', () => {
  assert.deepEqual(askedOf('claude', { tool_input: { command: 'make' }, cwd: '/srv' }), { command: 'make', cwd: '/srv' })
  assert.deepEqual(askedOf('antigravity', { toolCall: { name: 'run_command', args: { CommandLine: 'make', Cwd: '/srv' } } }), { command: 'make', cwd: '/srv' })
  assert.deepEqual(askedOf('claude', {}), { command: '', cwd: '' })
})

test('it asks under one id until the answer is yes', async () => {
  const asked: Turn[] = []
  await waitTurn({ command: 'make', cwd: '/srv' }, { mostMs: 60_000, ask: async turn => asked.push(turn) === 2 })
  assert.equal(asked.length, 2)
  assert.equal(new Set(asked.map(a => a.id)).size, 1)
})

test('it stops asking once its time is up, and asks nothing without a command', async () => {
  let clock = 0
  let asks = 0
  const ask = async (): Promise<boolean> => {
    asks++
    clock += 1000
    return false
  }
  await waitTurn({ command: '', cwd: '' }, { mostMs: 1000, ask, now: () => clock })
  assert.equal(asks, 0)
  await waitTurn({ command: 'make', cwd: '' }, { mostMs: 1000, ask, now: () => clock })
  assert.equal(asks, 1)
})
