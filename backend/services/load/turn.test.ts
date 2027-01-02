import assert from 'node:assert/strict'
import { test } from 'node:test'
import { Answer, type Turn, askedOf, waitTurn } from './turn.ts'

test('the command and its folder are read from each coding agent’s own event', () => {
  assert.deepEqual(askedOf('claude', { tool_input: { command: 'make' }, cwd: '/srv' }), { command: 'make', cwd: '/srv' })
  assert.deepEqual(askedOf('antigravity', { toolCall: { name: 'run_command', args: { CommandLine: 'make', Cwd: '/srv' } } }), { command: 'make', cwd: '/srv' })
  assert.deepEqual(askedOf('claude', {}), { command: '', cwd: '' })
})

function asker(...answers: Answer[]) {
  const asked: Turn[] = []
  let clock = 0
  const ask = async (turn: Turn): Promise<Answer> => {
    asked.push(turn)
    clock += 1000
    return answers.length > 1 ? (answers.shift() ?? Answer.None) : answers[0]
  }
  return { asked, wait: (mostMs: number, command = 'make') => waitTurn({ command, cwd: '/srv' }, { mostMs, ask, now: () => clock }) }
}

test('it asks under one id until the answer is yes', async () => {
  const a = asker(Answer.No, Answer.Yes)
  const ended = await a.wait(60_000)
  assert.deepEqual([ended.how, ended.ms, a.asked.length], ['started', 2000, 2])
  assert.deepEqual(new Set(a.asked.map(x => x.id)), new Set([ended.id]))
})

test('it gives up once its time is up, and asks nothing without a command', async () => {
  const a = asker(Answer.No)
  assert.equal((await a.wait(1000)).how, 'gave up')
  assert.equal(a.asked.length, 1)
  await a.wait(1000, '')
  assert.equal(a.asked.length, 1)
})

test('with no dominusd it goes at once, and a turn already waited for outlasts a restart', async () => {
  const gone = asker(Answer.None)
  assert.equal((await gone.wait(60_000)).how, 'no answer')
  assert.equal(gone.asked.length, 1)
  const back = asker(Answer.No, Answer.None, Answer.No, Answer.Yes)
  assert.equal((await back.wait(60_000)).how, 'started')
  const left = asker(Answer.No, Answer.None)
  assert.equal((await left.wait(60_000)).how, 'no answer')
  assert.equal(left.asked.length, 6)
})
