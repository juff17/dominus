import assert from 'node:assert/strict'
import { test } from 'node:test'

import { nextFree, sends } from './sends.ts'

const p = (id: string, isRunning = false) => ({ id, isRunning })
const running = (snap: { proposals: { id: string; isRunning: boolean }[] }) => snap.proposals.filter(x => x.isRunning).map(x => x.id)

test('one being sent shows as running before the backend says so, and is never begun twice', () => {
  const s = sends()
  const snap = { at: 1, proposals: [p('a'), p('b')] }
  assert.equal(s.mark(snap), snap, 'untouched while nothing is sent')
  assert.equal(s.begin('a'), true)
  assert.equal(s.begin('a'), false)
  assert.deepEqual(running(s.mark(snap)), ['a'])
  assert.deepEqual(running(snap), [], 'what the backend sent stays as it was')
})

test('one that failed can be sent again, and says what the backend says', () => {
  const s = sends()
  s.begin('a')
  s.end('a', false)
  assert.deepEqual(running(s.mark({ proposals: [p('a')] })), [])
  assert.equal(s.begin('a'), true)
})

test('one that was sent stays held until the backend no longer lists it', () => {
  const s = sends()
  s.begin('a')
  s.end('a', true)
  assert.deepEqual(running(s.mark({ proposals: [p('a')] })), ['a'])
  assert.equal(s.begin('a'), false)
  s.mark({ proposals: [] })
  assert.deepEqual(running(s.mark({ proposals: [p('a')] })), [], 'back later, as one that failed when it was due')
  assert.equal(s.begin('a'), true)
})

test('one that was sent is let go when it comes back with a newer result, though the list without it was missed', () => {
  let now = 100
  const s = sends(() => now)
  s.begin('a')
  now = 200
  s.end('a', true)
  const failed = (at: number) => ({ proposals: [{ ...p('a'), result: { at } }] })
  assert.deepEqual(running(s.mark(failed(50))), ['a'], 'why it failed the time before says nothing of this send')
  assert.deepEqual(running(s.mark(failed(300))), [])
  assert.equal(s.begin('a'), true)
})

test('the next one is the first below that isn’t being sent, then the closest above', () => {
  const list = [p('a'), p('b'), p('c', true), p('d')]
  assert.equal(nextFree(list, 'b')?.id, 'd')
  assert.equal(nextFree(list, 'd')?.id, 'b')
  assert.equal(nextFree(list, 'a', x => x.id === 'a')?.id, undefined)
  assert.equal(nextFree(list, 'gone')?.id, 'a')
  assert.equal(nextFree([p('a'), p('c', true)], 'a'), undefined)
})
