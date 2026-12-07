import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { lstatSync, mkdtempSync, readFileSync, readdirSync, statSync, symlinkSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { test } from 'node:test'

import { readJson, readPlain, readTextFile, writeAtomic } from './json.ts'

const dir = () => mkdtempSync(join(tmpdir(), 'json-test-'))

test('writeAtomic writes the whole file, owner-only, and leaves no temp file behind', () => {
  const d = dir()
  const file = join(d, 'sub', 'settings.json')
  writeAtomic(file, '{"a":1}\n')
  writeAtomic(file, '{"a":2}\n')
  assert.equal(readFileSync(file, 'utf8'), '{"a":2}\n')
  assert.equal(statSync(file).mode & 0o777, 0o600)
  assert.deepEqual(readdirSync(join(d, 'sub')), ['settings.json'])
  writeAtomic(join(d, 'shared'), 'x', 0o644)
  assert.equal(statSync(join(d, 'shared')).mode & 0o777, 0o644)
})

// A sandboxed agent may write the hub's state folder: a symlink it plants at
// the old pid-named temp file must never carry the write, or the rename,
// anywhere else.
test('writeAtomic never writes through a symlink planted where the temp file used to be', () => {
  const d = dir()
  const file = join(d, 'settings.json')
  const victim = join(d, 'victim')
  writeFileSync(victim, 'untouched')
  symlinkSync(victim, `${file}.${process.pid}.tmp`)
  writeAtomic(file, 'ours')
  assert.equal(readFileSync(victim, 'utf8'), 'untouched')
  assert.equal(readFileSync(file, 'utf8'), 'ours')
  assert.ok(!lstatSync(file).isSymbolicLink())
})

test('a writeAtomic that fails leaves no temp file', () => {
  const d = dir()
  const file = join(d, 'settings.json')
  // A folder where the file should be: the rename fails.
  writeAtomic(join(file, 'inner'), 'x')
  assert.throws(() => writeAtomic(file, 'ours'))
  assert.deepEqual(readdirSync(d), ['settings.json'])
})

// An agent can put a FIFO where the hub reads (todos.json, a pane file): a
// plain read would wait for a writer, and dominusd with it.
test('a FIFO is refused at once, never waited on', () => {
  const fifo = join(dir(), 'todos.json')
  spawnSync('mkfifo', [fifo])
  assert.throws(() => readPlain(fifo), /not a plain file/)
  const r = readJson(fifo)
  assert.ok(!r.found && !r.missing)
  assert.equal(readTextFile(fifo), undefined)
  const file = join(dir(), 'a.json')
  writeFileSync(file, '{"a":1}')
  assert.deepEqual(readJson(file), { found: true, value: { a: 1 } })
})
