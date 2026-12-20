import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { mkdtempSync, rmSync, symlinkSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { test } from 'node:test'

process.env.AGENT_HUB_LOG_DIR ??= mkdtempSync(join(tmpdir(), 'babysit-notes-log-'))
const { loadNotes } = await import('./babysit.ts')

const MESSAGE = 'Babysit notes were read through a link or blocked on a FIFO. They sit in ~/.cache, which agents can write, so read them only as a plain file and only for NOTE_KEYS.'

test('notes behind a link or at a FIFO read as none, at once, as agents can write the cache they sit in', t => {
  const dir = mkdtempSync(join(tmpdir(), 'babysit-notes-'))
  t.after(() => rmSync(dir, { recursive: true, force: true }))
  const planted = join(dir, 'planted.json')
  writeFileSync(planted, JSON.stringify({ worktree: '/w', lease_sha: 'abc' }))
  symlinkSync(planted, join(dir, 'linked.json'))
  assert.deepEqual(loadNotes(join(dir, 'linked.json')), {}, MESSAGE)
  assert.equal(spawnSync('mkfifo', [join(dir, 'piped.json')]).status, 0)
  assert.deepEqual(loadNotes(join(dir, 'piped.json')), {}, MESSAGE)
})
