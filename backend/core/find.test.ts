import assert from 'node:assert/strict'
import { test } from 'node:test'

import { fromHit, hitsIn, holds } from './find.ts'

test('every word must be somewhere in the texts, in any order and any case', () => {
  const texts = ['Session browser', 'payments']
  for (const q of ['', '  ', 'session browser', 'browser SESSION', 'pay sess', 'rowse']) assert.equal(holds(q, texts), true, q)
  for (const q of ['session refunds', 'refunds']) assert.equal(holds(q, texts), false, q)
})

test('a whole phrase is marked as one hit, else each word is', () => {
  const hits = (text: string, q: string) => hitsIn(text, q).filter(m => m.isHit).map(m => m.text)
  assert.deepEqual(hits('The Session browser, a session', 'session browser'), ['Session browser'])
  assert.deepEqual(hits('A browser for a Session', 'session browser'), ['browser', 'Session'])
  assert.deepEqual(hits('Refunds', ' '), [])
  assert.equal(hitsIn('A browser for a Session', 'session browser').map(m => m.text).join(''), 'A browser for a Session')
})

test('a long line is cut to start just before its first hit, for a narrow list', () => {
  const line = 'Retry the login on a 502, and then it retries twice'
  assert.equal(fromHit(line, 'twice retries'), '…then it retries twice')
  assert.equal(fromHit('It retries twice', 'retries'), 'It retries twice')
  assert.equal(fromHit(line, 'refunds'), line)
  assert.equal(fromHit('averyveryverylongword', 'word'), '…word')
})
