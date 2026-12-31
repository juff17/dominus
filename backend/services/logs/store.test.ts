import assert from 'node:assert/strict'
import { chmodSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { test } from 'node:test'
import { collection } from './store.ts'

const quiet = { warn: () => {}, error: () => {} }

test('an item whose save fails is not kept in memory, and the next one saves once the file opens', { skip: process.getuid?.() === 0 }, () => {
  const dir = mkdtempSync(join(tmpdir(), 'log-store-'))
  const file = join(dir, 'watchers.json')
  const open = () => collection(file, v => (typeof v.id === 'string' ? { id: v.id } : null), quiet)
  try {
    writeFileSync(file, '{"items":[{"id":"old"}]}')
    chmodSync(file, 0o000)
    const watchers = open()
    assert.throws(() => watchers.put({ id: 'lost' }), /EACCES/)
    assert.deepEqual(watchers.all(), [])
    chmodSync(file, 0o600)
    watchers.put({ id: 'new' })
    assert.deepEqual(open().all(), [{ id: 'new' }])
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})
