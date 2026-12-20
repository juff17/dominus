import assert from 'node:assert/strict'
import { existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { test } from 'node:test'

import { approvalsDir, every, expire } from './babysit.ts'

process.env.AGENT_HUB_LOG_DIR ??= mkdtempSync(join(tmpdir(), 'watchers-babysit-'))

test('a sweep skips a file not named for its id, so it never removes another proposal’s file', t => {
  const why = 'A sweep removed a proposal file other than the one it read. Skip any file whose name isn’t <id>.json, so a dismiss or sweep can’t remove another file.'
  const root = mkdtempSync(join(tmpdir(), 'babysit-sweep-'))
  const was = process.env.XDG_RUNTIME_DIR
  process.env.XDG_RUNTIME_DIR = root
  t.after(() => {
    if (was === undefined) delete process.env.XDG_RUNTIME_DIR
    else process.env.XDG_RUNTIME_DIR = was
    rmSync(root, { recursive: true, force: true })
  })
  const dir = approvalsDir()
  mkdirSync(dir, { recursive: true })
  const theirs = { id: 'b', kind: 'reply', status: 'pending', pr: { key: 'h/o/r#2' } }
  writeFileSync(join(dir, 'a.json'), JSON.stringify({ ...theirs, pr: { key: 'h/o/r#1' } }))
  writeFileSync(join(dir, 'b.json'), JSON.stringify(theirs))
  assert.deepEqual(expire('h/o/r#1', 'merged'), [], why)
  assert.equal(existsSync(join(dir, 'b.json')), true, why)
  assert.deepEqual(every(), [theirs], why)
})
