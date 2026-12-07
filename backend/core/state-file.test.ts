import assert from 'node:assert/strict'
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, utimesSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { test } from 'node:test'

import { readStateFile, updateStateFile, withFileLock, writeStateFile } from './state-file.ts'

const folder = (t: { after: (fn: () => void) => void }): string => {
  const dir = mkdtempSync(join(tmpdir(), 'state-file-'))
  t.after(() => rmSync(dir, { recursive: true, force: true }))
  return dir
}

const counts = (v: unknown): Record<string, number> => (typeof v === 'object' && v !== null && !Array.isArray(v) ? (v as Record<string, number>) : {})

test('a missing or broken file reads as the empty value; a broken one is logged', t => {
  const file = join(folder(t), 'a.json')
  const warned: string[] = []
  const log = { warn: (m: string) => void warned.push(m) }
  assert.deepEqual(readStateFile({ file, parse: counts, log, unreadable: 'a unreadable' }), {})
  writeFileSync(file, '{not json')
  assert.deepEqual(readStateFile({ file, parse: counts, log, unreadable: 'a unreadable' }), {})
  assert.deepEqual(warned, ['a unreadable'])
})

test('an update starts from what is on disk now, not what was read before', t => {
  const file = join(folder(t), 'a.json')
  writeStateFile(file, { mine: 1 })
  const before = readStateFile({ file, parse: counts })
  // Another process writes meanwhile.
  writeStateFile(file, { mine: 1, theirs: 2 })
  const after = updateStateFile({ file, parse: counts }, now => ({ ...now, mine: (before.mine ?? 0) + 1 }))
  assert.deepEqual(after, { mine: 2, theirs: 2 })
  assert.deepEqual(JSON.parse(readFileSync(file, 'utf8')), { mine: 2, theirs: 2 })
  assert.equal(existsSync(`${file}.lock`), false, 'the lock goes once done')
})

const quiet = { warn: () => {} }

test('a held lock makes the update wait, then fail; a stale one is taken over', t => {
  const file = join(folder(t), 'a.json')
  mkdirSync(`${file}.lock`)
  assert.throws(() => withFileLock(file, () => 1, { timeoutMs: 30, log: quiet }), /is held/)
  const old = (Date.now() - 60_000) / 1000
  utimesSync(`${file}.lock`, old, old)
  assert.equal(
    withFileLock(file, () => 7, { log: quiet }),
    7,
  )
})

// The lock was a file before it was a folder: one a process left behind as
// it died goes stale the same way.
test('a stale lock file from before is taken over too', t => {
  const file = join(folder(t), 'a.json')
  writeFileSync(`${file}.lock`, '')
  const old = (Date.now() - 60_000) / 1000
  utimesSync(`${file}.lock`, old, old)
  assert.equal(
    withFileLock(file, () => 7, { log: quiet }),
    7,
  )
  assert.equal(existsSync(`${file}.lock`), false)
})

test('a lock left by a process that just died is waited out, not reported as held', t => {
  const file = join(folder(t), 'a.json')
  mkdirSync(`${file}.lock`)
  assert.equal(
    withFileLock(file, () => 7, { log: quiet }),
    7,
  )
})

test('the lock goes when the change throws', t => {
  const file = join(folder(t), 'a.json')
  assert.throws(() =>
    updateStateFile({ file, parse: counts }, () => {
      throw new Error('no')
    }),
  )
  assert.equal(existsSync(`${file}.lock`), false)
})
