import assert from 'node:assert/strict'
import { mkdtempSync, readFileSync, readdirSync, rmSync, statSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { test } from 'node:test'
import { MESSAGE_MOST, oneLine, writeNote } from './notes.ts'

test('a note is one file, named for its moment and pid, in the shape the inbox reads', () => {
  const dir = mkdtempSync(join(tmpdir(), 'notes-'))
  try {
    const n = writeNote('acme/api !412', 'Pipeline failed\non test:unit', { session: 's-1', pane: '%4', pid: 4821 }, dir, 1_764_851_200_123)
    assert.match(n.file, /^1764851200123\d{6}-4821$/)
    assert.deepEqual(readdirSync(dir), [`${n.file}.json`])
    assert.equal(statSync(join(dir, `${n.file}.json`)).mode & 0o777, 0o600)
    assert.deepEqual(JSON.parse(readFileSync(join(dir, `${n.file}.json`), 'utf8')), { title: 'acme/api !412', message: 'Pipeline failed on test:unit', at: 1_764_851_200_123, session: 's-1', pane: '%4' })
    assert.equal(writeNote('t', 'x'.repeat(MESSAGE_MOST + 9), { session: 's', pane: '', pid: 1 }, dir).message.length, MESSAGE_MOST)
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})

test('one line: control characters and line separators become spaces', () => {
  assert.equal(oneLine(' a\r\n\tb\u2028c\u0007 '), 'a b c')
})
