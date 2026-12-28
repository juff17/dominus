import assert from 'node:assert/strict'
import { test } from 'node:test'
import { run, runSync } from './proc.ts'

test('run ends the child’s stdin, so a command that reads it finishes instead of waiting until its timeout', async () => {
  const r = await run(['cat'], { timeout: 5000 })
  assert.deepEqual([r.ok, r.out], [true, ''], 'run() must end the child’s stdin. claude -p waits for input on a stdin that isn’t a terminal, so the call would hang until its timeout.')
})

test('a command that ignores being stopped at its timeout is killed, or whoever asked would wait forever', async () => {
  const r = await run([process.execPath, '-e', "process.on('SIGTERM', () => {}); setInterval(() => {}, 1000); console.log('up')"], { timeout: 3000 })
  assert.deepEqual([r.ok, r.exit, r.code, r.out], [false, null, 'ETIMEDOUT', 'up\n'])
})

test('a program or argument no process can take is a failed run, not a throw', async () => {
  const bad = await run(['git', '-C', 'a\0b', 'status'])
  assert.deepEqual([bad.ok, bad.exit], [false, null])
  assert.match(bad.err, /null bytes/)
  assert.equal(runSync(['git', 'a\0b']).ok, false)
})
