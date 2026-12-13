import assert from 'node:assert/strict'
import type { ChildProcess } from 'node:child_process'
import { EventEmitter } from 'node:events'
import { PassThrough } from 'node:stream'
import { test } from 'node:test'
import { chromiumArgs, isSandboxFailure, overPipe } from './chromium.ts'

function fakeChild() {
  const stdio = [null, null, new PassThrough(), new PassThrough(), new PassThrough()]
  const child = Object.assign(new EventEmitter(), { stdio, stderr: stdio[2], pid: 7, exitCode: null, signalCode: null, kill: () => true })
  return { child: child as unknown as ChildProcess, fromBrowser: stdio[4] as PassThrough, toBrowser: stdio[3] as PassThrough }
}

test('messages split anywhere, even inside a character, arrive whole and in order', () => {
  const { child, fromBrowser } = fakeChild()
  const got: string[] = []
  overPipe(child).onMessage(m => got.push(m))
  const bytes = Buffer.from('{"a":"é"}\0{"b":2}\0{"c":"✓"}\0')
  for (let i = 0; i < bytes.length; i += 3) fromBrowser.write(bytes.subarray(i, i + 3))
  assert.deepEqual(got, ['{"a":"é"}', '{"b":2}', '{"c":"✓"}'])
})

test('a 20 MB message in 64 KB chunks is read in linear time', () => {
  const { child, fromBrowser } = fakeChild()
  let n = 0
  overPipe(child).onMessage(m => (n = m.length))
  const msg = Buffer.from(`${JSON.stringify({ id: 1, result: { data: 'A'.repeat(20 * 1024 * 1024) } })}\0`)
  const started = performance.now()
  for (let i = 0; i < msg.length; i += 65536) fromBrowser.write(msg.subarray(i, i + 65536))
  assert.equal(n, msg.length - 1)
  assert.ok(performance.now() - started < 1000, `${Math.round(performance.now() - started)} ms`)
})

test('a message to Chromium ends with a NUL, and the sandbox is off only when asked', () => {
  const { child, toBrowser } = fakeChild()
  overPipe(child).send('{"id":1}')
  assert.equal(toBrowser.read()?.toString(), '{"id":1}\0')
  assert.ok(!chromiumArgs('/p', true).includes('--no-sandbox'))
  assert.ok(chromiumArgs('/p', false).includes('--no-sandbox'))
  assert.ok(isSandboxFailure('[1:1:FATAL:zygote_host_impl_linux.cc(127)] No usable sandbox!'))
  assert.ok(!isSandboxFailure('DevTools listening'))
})
