import assert from 'node:assert/strict'
import { mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { after, test } from 'node:test'
import { START } from './layout.ts'
import { clearHub, readHub, saveHub } from './store.ts'

const root = mkdtempSync(join(tmpdir(), 'hub-store-'))
after(() => rmSync(root, { recursive: true, force: true }))

function logs() {
  const lines: { message: string; fields: Record<string, unknown> }[] = []
  return { lines, warn: (message: string, fields: Record<string, unknown>) => void lines.push({ message, fields }) }
}

function place(name: string) {
  const dir = join(root, name)
  mkdirSync(dir)
  const file = join(dir, 'hub.json')
  const kept = () => readdirSync(dir).filter(f => f.startsWith('hub.json.broken-'))
  return { file, kept, read: (f: string) => readFileSync(join(dir, f), 'utf8') }
}

test('a missing file gives the starting layout and no warning', () => {
  const log = logs()
  const r = readHub(log, join(root, 'none.json'))
  assert.deepEqual([r.layout, r.isDefault, r.isUnreadable], [START, true, false])
  assert.equal(log.lines.length, 0)
})

test('a file that isn’t a layout warns once per version, and never logs what it holds', () => {
  const { file } = place('bad')
  const log = logs()
  writeFileSync(file, 'ghp_secret-looking text')
  assert.equal(readHub(log, file).isUnreadable, true)
  readHub(log, file)
  assert.equal(log.lines.length, 1)
  writeFileSync(file, '{"version":7,"widgets":[]}')
  assert.equal(readHub(log, file).isUnreadable, true)
  assert.deepEqual(log.lines.map(l => l.message), ['hub layout unreadable', 'hub layout unreadable'])
  assert.ok(!JSON.stringify(log.lines).includes('ghp_'))
})

test('saving over an unreadable file keeps the old one aside, and a second break keeps both', () => {
  const p = place('keep')
  writeFileSync(p.file, '{ the first layout, half written')
  saveHub(START, undefined, p.file)
  assert.equal(readHub(undefined, p.file).isDefault, false)
  saveHub(START, undefined, p.file)
  assert.equal(p.kept().length, 1)
  writeFileSync(p.file, '{ broken again')
  saveHub(START, undefined, p.file)
  assert.deepEqual(p.kept().map(p.read).sort(), ['{ broken again', '{ the first layout, half written'])
})

test('reset keeps an unreadable file aside too, and removes a readable one', () => {
  const p = place('reset')
  writeFileSync(p.file, '{ nope')
  clearHub(undefined, p.file)
  assert.deepEqual(p.kept().map(p.read), ['{ nope'])
  saveHub(START, undefined, p.file)
  clearHub(undefined, p.file)
  assert.equal(readHub(undefined, p.file).isDefault, true)
  assert.equal(p.kept().length, 1)
})

test('a folder where the file should be counts as unreadable and is moved aside on save', () => {
  const p = place('folder')
  mkdirSync(p.file)
  assert.equal(readHub(undefined, p.file).isUnreadable, true)
  saveHub(START, undefined, p.file)
  assert.equal(readHub(undefined, p.file).isDefault, false)
  assert.equal(p.kept().length, 1)
})
