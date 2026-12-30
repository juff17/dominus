import assert from 'node:assert/strict'
import { test } from 'node:test'

import { Op, frameOf, frameReader } from './socket.ts'

function masked(op: number, text: string, isLast = true): Buffer {
  const plain = Buffer.from(text)
  const frame = frameOf(op, plain)
  const head = Buffer.from(frame.subarray(0, frame.length - plain.length))
  head[0] = (isLast ? 0x80 : 0) | op
  head[1] |= 0x80
  const mask = Buffer.from([1, 2, 3, 4])
  return Buffer.concat([head, mask, Buffer.from(plain.map((b, i) => b ^ mask[i & 3]))])
}

test('frames of every length arrive whole, however the bytes are cut', () => {
  for (const size of [0, 5, 126, 70_000]) {
    const read: string[] = []
    const feed = frameReader(f => read.push(f.payload.toString()), () => assert.fail('bad'))
    const bytes = Buffer.concat([masked(Op.Text, 'a'.repeat(size)), masked(Op.Text, 'next')])
    for (let at = 0; at < bytes.length; at += 7000) feed(bytes.subarray(at, at + 7000))
    assert.deepEqual(read.map(r => r.length), [size, 4], `size ${size}`)
  }
})

test('a client frame without a mask is refused', () => {
  let bad = 0
  frameReader(() => assert.fail('read'), () => bad++)(frameOf(Op.Text, Buffer.from('hi')))
  assert.equal(bad, 1)
})
