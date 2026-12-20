import assert from 'node:assert/strict'
import { EventEmitter } from 'node:events'
import { test } from 'node:test'

import type { Streaming } from '../watchers/logs-stream.ts'
import { finished } from './world.ts'

function fakeStream() {
  let end = () => {}
  const ended = new Promise<void>(resolve => (end = resolve))
  const out = Object.assign(new EventEmitter(), { bytesRead: 0, readableEnded: false, isDestroyed: false, destroy: () => void (out.isDestroyed = true) })
  const s = { proc: { stdout: out }, exited: Promise.resolve(0), ended, code: () => 0, done: () => true } as unknown as Streaming
  return { s, out, end }
}

const block = (ms: number): void => {
  const until = performance.now() + ms
  while (performance.now() < until);
}

test('output still in the pipe is read to its end, however busy the loop was', async () => {
  const { s, out, end } = fakeStream()
  let chunks = 0
  const read = (): void => {
    if (out.isDestroyed) return
    out.bytesRead += 1000
    if (++chunks < 3) return void setImmediate(read)
    out.readableEnded = true
    end()
  }
  s.exited.then(() => setImmediate(() => {
    block(700)
    setImmediate(read)
  }))
  assert.equal(await finished(s), 0)
  assert.equal(chunks, 3, 'After kubectl or docker exits, read its pipe until it has been quiet for a moment, not for a fixed time. A busy dominusd had not read the last lines when the time ran out, and lost them without a word.')
  assert.equal(out.isDestroyed, false)
})

test('a pipe another process holds open is let go once it is quiet', async () => {
  const { s, out } = fakeStream()
  const started = performance.now()
  assert.equal(await finished(s), 0)
  assert.equal(out.isDestroyed, true)
  assert.ok(performance.now() - started < 3000, 'The wait for a quiet pipe must still end, because a child process can hold the pipe open.')
})

test('an aborted read lets go at once', async () => {
  const { s, out } = fakeStream()
  const stop = new AbortController()
  stop.abort()
  const started = performance.now()
  await finished(s, stop.signal)
  assert.equal(out.isDestroyed, true)
  assert.ok(performance.now() - started < 400)
})
