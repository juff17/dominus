import assert from 'node:assert/strict'
import { existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, symlinkSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { basename, join } from 'node:path'
import { afterEach, beforeEach, test } from 'node:test'
import { diagramStore, pictureName } from './diagram-store.ts'
import type { Diagram } from './diagrams.ts'

let dir: string
beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), 'diagram-store-'))
})
afterEach(() => rmSync(dir, { recursive: true, force: true }))

const warned: string[] = []
const log = { info: () => {}, warn: (m: string) => void warned.push(m) }
const open = () => diagramStore({ dir, log, now: () => 5 })
const d = (id: string, title = id): Diagram => Object.assign({ title, file: `/cache/${id}.png`, width: 4, height: 3 }, { kind: 'mermaid', source: 'flowchart TD' })
const png = () => Buffer.from('png')

test('kept diagrams outlive the store that kept them', () => {
  open().add('s1', 'Fix login', [d('1700000000000-ab', 'Login flow')], png)
  const s = open().session('s1')
  assert.equal(s?.title, 'Fix login')
  assert.deepEqual(s?.diagrams, [{ id: '1700000000000-ab', name: 'login-flow-1700000000000-ab.png', title: 'Login flow', width: 4, height: 3, at: 1700000000000, kind: 'mermaid', source: 'flowchart TD' }])
  assert.ok(existsSync(open().picture('s1', s.diagrams[0]) ?? ''))
})

test('a removed diagram never comes back, and its files go', () => {
  const store = open()
  store.add('s1', '', [d('a'), d('b')], png)
  store.remove('s1', ['a'])
  assert.deepEqual(store.session('s1')?.diagrams.map(x => x.id), ['b'])
  const again = open()
  again.add('s1', '', [d('a'), d('b')], png)
  assert.ok(again.isRemoved('a'))
  assert.deepEqual(again.session('s1')?.diagrams.map(x => x.id), ['b'])
  again.remove('s1', ['b'])
  assert.deepEqual(again.sessions(), [])
  assert.deepEqual(readdirSync(dir), ['removed.json'])
})

test('one removed before it was kept is never kept', () => {
  const store = open()
  store.remove('s1', ['a'])
  store.add('s1', '', [d('a')], png)
  assert.equal(store.session('s1'), undefined)
})

test('a picture that can’t be read is skipped with a warning, the others kept', () => {
  const store = open()
  warned.length = 0
  store.add('s1', '', [d('a'), d('b')], file => {
    if (file.includes('/a.')) throw new Error('gone')
    return png()
  })
  assert.deepEqual(store.session('s1')?.diagrams.map(x => x.id), ['b'])
  assert.deepEqual(warned, ['diagram not kept'])
})

test('a session id that is no plain name, or whose folder is a link, gets nothing written', () => {
  const store = open()
  const inside = `${basename(dir)}-out`
  store.add(`../${inside}`, '', [d('a')], png)
  assert.deepEqual([readdirSync(dir), existsSync(join(dir, '..', inside))], [[], false])
  const elsewhere = mkdtempSync(join(tmpdir(), 'diagram-elsewhere-'))
  try {
    mkdirSync(dir, { recursive: true })
    symlinkSync(elsewhere, join(dir, 's1'))
    assert.throws(() => store.add('s1', '', [d('a')], png), /is a link/)
    assert.deepEqual(readdirSync(elsewhere), [])
  } finally {
    rmSync(elsewhere, { recursive: true })
  }
})

test('file names come from titles, safe and short on any file system', () => {
  assert.equal(pictureName('../Login / flow: v2?', '1-a', '.png'), 'login-flow-v2-1-a.png')
  assert.equal(pictureName('!!!', '1-a', '.png'), '1-a.png')
  assert.ok(Buffer.byteLength(pictureName('図'.repeat(200), '1700000000000-ab12', '.png')) <= 143, 'Kept diagram file names must stay at most 143 bytes, eCryptfs’s limit, or the copy fails on an encrypted home.')
})

test('a damaged index or removed list is kept aside, not written over', () => {
  const asides = (at: string) => readdirSync(at).filter(f => f.includes('.broken-')).map(f => readFileSync(join(at, f), 'utf8'))
  open().add('s1', 'Fix login', [d('1700000000000-ab')], png)
  writeFileSync(join(dir, 's1', 'index.json'), '{"diagrams":[')
  writeFileSync(join(dir, 'removed.json'), '{"ids":[')
  const store = open()
  store.add('s1', 'Fix login', [d('1700000000000-cd')], png)
  store.remove('s1', ['gone'])
  assert.deepEqual(open().session('s1')?.diagrams.map(x => x.id), ['1700000000000-cd'])
  assert.deepEqual([asides(join(dir, 's1')), asides(dir)], [['{"diagrams":['], ['{"ids":[']])
})
