import assert from 'node:assert/strict'
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { after, test } from 'node:test'
import { START } from './layout.ts'
import { brokenFile, readHub, saveHub } from './store.ts'

const root = mkdtempSync(join(tmpdir(), 'hub-store-'))
after(() => rmSync(root, { recursive: true, force: true }))

function logs() {
  const lines: { message: string; fields: Record<string, unknown> }[] = []
  return { lines, warn: (message: string, fields: Record<string, unknown>) => void lines.push({ message, fields }) }
}

test('a missing file gives the starting layout and no warning', () => {
  const log = logs()
  const r = readHub(log, join(root, 'none.json'))
  assert.deepEqual([r.layout, r.isDefault, r.isUnreadable], [START, true, false])
  assert.equal(log.lines.length, 0)
})

test('a file that isn’t a layout warns once per version of the file', () => {
  const file = join(root, 'bad.json')
  const log = logs()
  writeFileSync(file, '{ nope')
  assert.equal(readHub(log, file).isUnreadable, true)
  readHub(log, file)
  assert.equal(log.lines.length, 1)
  writeFileSync(file, '{"version":7,"widgets":[]}')
  assert.equal(readHub(log, file).isUnreadable, true)
  assert.deepEqual(log.lines.map(l => l.message), ['hub layout unreadable', 'hub layout unreadable'])
})

test('saving over an unreadable file keeps the old one aside first', () => {
  const file = join(root, 'keep.json')
  writeFileSync(file, '{ the user’s layout, half written')
  saveHub(START, undefined, file)
  assert.equal(readFileSync(brokenFile(file), 'utf8'), '{ the user’s layout, half written')
  assert.equal(readHub(undefined, file).isDefault, false)
  saveHub(START, undefined, file)
  assert.equal(readFileSync(brokenFile(file), 'utf8'), '{ the user’s layout, half written')
})

test('saving over a readable file keeps nothing aside', () => {
  const file = join(root, 'good.json')
  saveHub(START, undefined, file)
  saveHub(START, undefined, file)
  assert.equal(existsSync(brokenFile(file)), false)
})
