import assert from 'node:assert/strict'
import { appendFileSync, mkdirSync, mkdtempSync, renameSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { test } from 'node:test'
import { watchPath } from './watching.ts'

const soon = async (isSo: () => boolean) => {
  const end = Date.now() + 5000
  // ast-grep-ignore: await-in-loop
  while (!isSo() && Date.now() < end) await new Promise(r => setTimeout(r, 5))
  assert.ok(isSo())
}

test('a folder is watched once it is there, again after it is replaced, and not after a stop', async () => {
  const root = mkdtempSync(join(tmpdir(), 'watch-folder-'))
  const dir = join(root, 'sessions')
  let n = 0
  const w = watchPath(dir, () => void n++)
  try {
    assert.equal(n, 0, 'nothing there yet')
    const replaced = async () => {
      rmSync(dir, { recursive: true, force: true })
      w.look()
      mkdirSync(dir)
      n = 0
      w.look()
      assert.equal(n, 1, 'what was written before the watch began counts as a change')
      writeFileSync(join(dir, 'one.json'), '{}')
      await soon(() => n > 1)
    }
    await replaced()
    await replaced()
    w.stop()
    n = 0
    let heard = 0
    const other = watchPath(dir, () => void heard++)
    heard = 0
    try {
      writeFileSync(join(dir, 'late.json'), '{}')
      await soon(() => heard > 0)
    } finally {
      other.stop()
    }
    assert.equal(n, 0, 'nothing is told after a stop')
  } finally {
    w.stop()
    rmSync(root, { recursive: true, force: true })
  }
})

test('a file is watched as itself: a write tells, one put in its place is found by the next look, and a file that is gone is not watched', async () => {
  const root = mkdtempSync(join(tmpdir(), 'watch-file-'))
  const file = join(root, 'talk.jsonl')
  let n = 0
  const w = watchPath(file, () => void n++)
  try {
    assert.equal(w.isOn(), false, 'nothing there yet')
    writeFileSync(file, 'one\n')
    w.look()
    assert.equal(w.isOn(), true)
    n = 0
    appendFileSync(file, 'two\n')
    await soon(() => n > 0)
    writeFileSync(`${file}.new`, 'other\n')
    n = 0
    renameSync(`${file}.new`, file)
    await soon(() => n > 0)
    w.look()
    n = 0
    appendFileSync(file, 'more\n')
    await soon(() => n > 0)
    rmSync(file)
    w.look()
    assert.equal(w.isOn(), false)
  } finally {
    w.stop()
    rmSync(root, { recursive: true, force: true })
  }
})
