import assert from 'node:assert/strict'
import { chmodSync, mkdirSync, mkdtempSync, renameSync, rmSync, symlinkSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, test } from 'node:test'
import { folderFiles } from './folder-files.ts'

let dir: string
beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), 'folder-files-'))
})
afterEach(() => {
  rmSync(dir, { recursive: true, force: true })
})

const put = (name: string, text: string) => writeFileSync(join(dir, name), text)
const swapIn = (name: string, text: string) => {
  put(`${name}.tmp`, text)
  renameSync(join(dir, `${name}.tmp`), join(dir, name))
}

function world(at = Date.now() + 1000) {
  const w = { now: at }
  const files = folderFiles(dir, n => n.endsWith('.json'), () => w.now)
  return { w, files, look: (...mayChange: string[]) => new Map(files.look(mayChange)) }
}

test('a file that is new, swapped or gone shows at the next look, whoever wrote it', () => {
  put('a.json', '1')
  put('note.txt', 'x')
  const { files, look } = world()
  const first = look()
  assert.deepEqual([...first.keys()], ['a.json'])
  put('b.json', '1')
  assert.deepEqual([...look().keys()], ['a.json', 'b.json'])
  swapIn('a.json', '2')
  assert.notEqual(look().get('a.json'), first.get('a.json'))
  rmSync(join(dir, 'a.json'))
  assert.deepEqual([...look().keys()], ['b.json'])
  assert.equal(files.changes(), 4)
})

test('a file written in place shows at once when it may change, and within ten seconds when it was not expected to', () => {
  put('a.json', '1')
  put('b.json', '1')
  const { w, files, look } = world()
  const first = look()
  put('a.json', '22')
  put('b.json', '22')
  const second = look('a.json')
  assert.notEqual(second.get('a.json'), first.get('a.json'))
  assert.equal(second.get('b.json'), first.get('b.json'), 'a file that is not expected to change was looked at, which costs a stat for each of them every second')
  w.now += 10_000
  assert.notEqual(look().get('b.json'), first.get('b.json'))
  const { changes } = files
  const was = changes()
  w.now += 10_000
  look('a.json')
  assert.equal(changes(), was, 'nothing changed')
})

test('a folder that changed a moment ago is looked at again, because a second change can leave the same time on it', () => {
  put('a.json', '1')
  const { look } = world(Date.now())
  const first = look()
  put('a.json', '22')
  assert.notEqual(look().get('a.json'), first.get('a.json'))
})

test('a folder that is missing, comes back or can’t be listed is never answered from memory', { skip: process.getuid?.() === 0 }, () => {
  put('a.json', '1')
  const { look } = world()
  assert.equal(look().size, 1)
  chmodSync(dir, 0o300)
  try {
    assert.throws(() => look(), /EACCES/)
    assert.throws(() => look(), /EACCES/)
  } finally {
    chmodSync(dir, 0o700)
  }
  assert.equal(look().size, 1)
  rmSync(dir, { recursive: true })
  assert.equal(look().size, 0)
  mkdirSync(dir)
  put('b.json', '1')
  assert.deepEqual([...look().keys()], ['b.json'])
})

test('a link in a loop doesn’t hide the other files', () => {
  symlinkSync('loop.json', join(dir, 'loop.json'))
  put('z.json', '1')
  assert.deepEqual([...world().look().keys()], ['loop.json', 'z.json'])
})
