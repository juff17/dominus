import assert from 'node:assert/strict'
import { test } from 'node:test'
import { countWhileSending, followUnsent, joinUnsent, keptBy, lossesNow, withoutText } from './unsent.ts'

test('every store that joins is asked and heard, and two that lose the same are named once', () => {
  let heard = 0
  const stop = followUnsent(() => void heard++)
  const notes = keptBy<string>('sending your note', v => v !== '')
  const replies = keptBy<string>('sending your note', v => v !== '')
  let isEdited = false
  const edits = joinUnsent('saving your edit', () => isEdited)
  assert.deepEqual(lossesNow(), [])
  notes.set('a', 'half')
  replies.set('a', 'half')
  isEdited = true
  edits.tell()
  assert.deepEqual([lossesNow(), heard], [['sending your note', 'saving your edit'], 3])
  notes.set('a', '')
  replies.delete('a')
  replies.delete('a')
  isEdited = false
  assert.deepEqual([lossesNow(), heard], [[], 5])
  stop()
})

test('what is being sent counts until it is answered, also when it fails, and two at once count until the last', async () => {
  const sending = countWhileSending('sending it')
  const ends: (() => void)[] = []
  const wait = () => new Promise<string>((done, fail) => void ends.push(ends.length ? () => fail(new Error('refused')) : () => done('ok')))
  const first = sending(wait)
  const second = sending(wait)
  assert.deepEqual(lossesNow(), ['sending it'])
  ends[0]()
  assert.equal(await first, 'ok')
  assert.deepEqual(lossesNow(), ['sending it'])
  ends[1]()
  await assert.rejects(second, /refused/)
  assert.deepEqual(lossesNow(), [])
})

test('the newest kept one that fits is found', () => {
  const kept = keptBy<number>('x', () => false)
  kept.set('a', 1)
  kept.set('b', 2)
  kept.set('a', 3)
  assert.deepEqual([kept.findLast(() => true), kept.findLast(v => v < 3), kept.findLast(v => v > 3)], [['a', 3], ['b', 2], undefined])
})

test('the question names all that would be lost', () => {
  assert.equal(withoutText(['sending your message']), 'Leave without sending your message?')
  assert.equal(withoutText(['a', 'b'], 'Restart'), 'Restart without a or b?')
  assert.equal(withoutText(['a', 'b', 'c']), 'Leave without a, b or c?')
})
