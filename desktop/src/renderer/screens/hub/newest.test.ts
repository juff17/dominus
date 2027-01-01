import assert from 'node:assert/strict'
import { test } from 'node:test'
import { newestDrawing } from './newest.ts'

const session = (id: string, isOpen: boolean, ...at: number[]) => ({ id, title: id, isOpen, isInHistory: !isOpen, diagrams: at.map(n => ({ id: `${id}-${n}`, title: '', at: n })) })
const newest = (...sessions: ReturnType<typeof session>[]) => {
  const found = newestDrawing(sessions)
  return found && [found.session.id, found.d.id]
}

test('the newest drawing is the last one drawn, whichever session drew it', () => {
  assert.deepEqual(newest(session('first', true, 10, 20), session('second', true, 15, 30)), ['second', 'second-30'])
  assert.deepEqual(newest(session('open', true, 20), session('closed', false, 40)), ['closed', 'closed-40'])
  assert.deepEqual(newest(session('none', true), session('only', true, 1, 2)), ['only', 'only-2'])
})

test('with no times to go by it is the last of the first session, and with no drawings none', () => {
  assert.deepEqual(newest(session('first', true, 0, 0), session('second', true, 0)), ['first', 'first-0'])
  assert.equal(newest(session('none', true)), undefined)
  assert.equal(newest(), undefined)
})
