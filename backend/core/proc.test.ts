import assert from 'node:assert/strict'
import { test } from 'node:test'
import { run } from './proc.ts'

test('run ends the child’s stdin, so a command that reads it finishes instead of waiting until its timeout', async () => {
  const r = await run(['cat'], { timeout: 5000 })
  assert.deepEqual([r.ok, r.out], [true, ''], 'run() must end the child’s stdin. claude -p waits for input on a stdin that isn’t a terminal, so the call would hang until its timeout.')
})
