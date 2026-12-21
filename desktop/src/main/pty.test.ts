import assert from 'node:assert/strict'
import { test } from 'node:test'
import { open } from './pty.ts'

test('a terminal starts at the size asked for, over its own resize pipe', async () => {
  let text = ''
  const code = await new Promise<number | null>(done => {
    open(1, 'a', ['sh', '-c', 'stty size'], '', 91, 37, { data: (_, s) => (text += s), exit: (_, c) => done(c) })
  })
  assert.equal(code, 0, text)
  assert.match(text, /37 91/)
})
