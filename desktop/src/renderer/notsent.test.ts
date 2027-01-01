import assert from 'node:assert/strict'
import { test } from 'node:test'
import { MaybeSent, sendProblem } from './notsent.ts'

test('a message counts as not sent only when it is sure that none of it arrived', () => {
  for (const [status, isTyped, message] of [
    [200, false, 'Its terminal shows a menu. Finish there first.'],
    [404, false, 'That agent is gone'],
    [409, false, 'The agent is stopped'],
    [503, false, 'Dominus is finishing'],
    [0, false, 'connect ENOENT /run/api.sock'],
    [0, false, 'connect ECONNREFUSED /run/api.sock'],
  ] as const) {
    const err = sendProblem(status, isTyped, message)
    assert.deepEqual([err instanceof MaybeSent, err.message], [false, message])
  }
  for (const [status, isTyped, message] of [
    [200, true, 'It’s typed in the agent’s terminal but not sent. Finish it there.'],
    [500, false, 'Something went wrong'],
    [0, false, 'socket hang up'],
    [0, false, 'dominusd gave no answer in 60 s'],
  ] as const) {
    const err = sendProblem(status, isTyped, message)
    assert.deepEqual([err instanceof MaybeSent, err.message], [true, message])
  }
})
