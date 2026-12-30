import assert from 'node:assert/strict'
import { test } from 'node:test'

import { chromePath } from '../../agents/browser-env.ts'
import { chromeArgs, messageReader } from './chrome.ts'

test('Chrome comes from the system, never from a folder an agent can write', () => {
  const asked: string[] = []
  assert.equal(chromePath({}, p => (asked.push(p), false)), null)
  assert.ok(asked.every(p => /^\/(usr|opt|snap)\//.test(p)), asked.join(' '))
})

test('Chrome is driven over a pipe, with no port, and draws at twice the density', () => {
  const args = chromeArgs('/p')
  assert.ok(args.includes('--remote-debugging-pipe'))
  assert.ok(args.includes('--force-device-scale-factor=2'))
  assert.ok(!args.some(a => a.startsWith('--remote-debugging-port') || a === '--no-sandbox'))
})

test('pipe messages are split on the zero byte, across chunks', () => {
  const read: string[] = []
  const feed = messageReader(m => read.push(m))
  for (const chunk of ['{"a', '":1}\0{"b":2}\0{', '}\0']) feed(Buffer.from(chunk))
  assert.deepEqual(read, ['{"a":1}', '{"b":2}', '{}'])
})
