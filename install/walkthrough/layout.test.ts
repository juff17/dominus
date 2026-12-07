import assert from 'node:assert/strict'
import { mkdtempSync, readFileSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { test } from 'node:test'

import { layoutFile, readHeader, writeHeader } from './layout.ts'

const box = () => {
  const dir = mkdtempSync(join(tmpdir(), 'layout-'))
  return { file: join(dir, 'ghostty', 'layout.env'), settings: join(dir, 'settings.json') }
}

test('layout.env lives in the Ghostty config folder', () => {
  assert.equal(layoutFile({ XDG_CONFIG_HOME: '/c' }), '/c/ghostty/layout.env')
})

test('with no file, the header follows what Settings › Layout kept, else shows', () => {
  const b = box()
  assert.equal(readHeader(b.file, b.settings), true)
  writeFileSync(b.settings, JSON.stringify({ 'layout.header': false }))
  assert.equal(readHeader(b.file, b.settings), false)
})

test('writing the header keeps your other lines, and the first write carries the old btop height over', () => {
  const b = box()
  writeFileSync(b.settings, JSON.stringify({ 'layout.header': false, 'layout.topRows': 14 }))
  writeHeader(true, b.file, b.settings)
  assert.equal(readFileSync(b.file, 'utf8').split('\n').filter(l => !l.startsWith('#')).join('\n'), 'GHOSTTY_TOP_ROWS=14\nGHOSTTY_HEADER=1\n')
  assert.equal(readHeader(b.file, b.settings), true, 'the file wins over Settings')
  writeFileSync(b.file, '# mine\nGHOSTTY_TOP_ROWS=8\nGHOSTTY_HEADER=1\n')
  writeHeader(false, b.file, b.settings)
  assert.equal(readFileSync(b.file, 'utf8'), '# mine\nGHOSTTY_TOP_ROWS=8\nGHOSTTY_HEADER=0\n')
  assert.equal(readHeader(b.file, b.settings), false)
})
