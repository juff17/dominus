import assert from 'node:assert/strict'
import { existsSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { test } from 'node:test'

import { fileStore } from './engine.ts'
import { watched } from './watched.ts'

test('a sweep skips a file not named for its id, so it never removes another proposal’s file', t => {
  const why = 'A sweep removed a proposal file other than the one it read. Skip any file whose name isn’t <id>.json, so a dismiss or sweep can’t remove another file.'
  const dir = mkdtempSync(join(tmpdir(), 'watched-sweep-'))
  t.after(() => rmSync(dir, { recursive: true, force: true }))
  const theirs = { id: 'b', kind: 'reply', status: 'pending', pr: { key: 'h/o/r#2' } }
  writeFileSync(join(dir, 'a.json'), JSON.stringify({ ...theirs, pr: { key: 'h/o/r#1' } }))
  writeFileSync(join(dir, 'b.json'), JSON.stringify(theirs))
  writeFileSync(join(dir, 'copy.json'), JSON.stringify({ ...theirs, title: 'Reply', session: 's', status: 'done' }))
  assert.deepEqual(watched(fileStore(dir)).outcomes('h/o/r#2', 's'), [], 'an outcome of a copy was told')
  assert.deepEqual(watched(fileStore(dir)).withdraw({ what: 'everything', pr: 'h/o/r#1' }), [], why)
  assert.equal(existsSync(join(dir, 'b.json')), true, why)
})
