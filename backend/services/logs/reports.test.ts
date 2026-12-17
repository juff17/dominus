import assert from 'node:assert/strict'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { after, test } from 'node:test'
import { logger } from '../../core/log.ts'
import { type NewReport, reportBook } from './reports.ts'

const dirs: string[] = []
after(() => dirs.forEach(d => rmSync(d, { recursive: true, force: true })))
function setup() {
  const dir = mkdtempSync(join(tmpdir(), 'reports-'))
  dirs.push(dir)
  const notes: string[] = []
  const book = reportBook({ now: () => 1_000_000, log: logger('logs'), dir, note: r => `n${notes.push(r.title)}`, dropNote: () => {} })
  const add = (title: string, o: Partial<NewReport> = {}) => book.add({ watcherId: 'wa', watcher: 'A', kind: 'needs_you', title, why: '', next: '', services: [], lines: [], sameAs: null, replaces: null, ...o })
  return { book, add, notes }
}

test('replacing a report keeps the others with the same cause on its card', () => {
  const { book, add } = setup()
  const first = add('first')
  const other = add('other', { watcherId: 'wb', sameAs: first.id })
  const next = add('first, worse', { replaces: first.id })
  assert.equal(book.get(other.id)?.sameAs, next.id)
  book.done(next.id)
  assert.deepEqual(book.open(), [])
})

test('what needs the user is told once for a cause, even when its first report did not need them', () => {
  const { add, notes } = setup()
  const first = add('odd', { kind: 'worth_knowing' })
  add('now it matters', { watcherId: 'wb', sameAs: first.id })
  add('the same again', { watcherId: 'wc', sameAs: first.id })
  assert.deepEqual(notes, ['now it matters'])
})

test('a replacement is told again once its old cause was closed', () => {
  const { book, add, notes } = setup()
  const first = add('first')
  const mine = add('mine', { watcherId: 'wb', sameAs: first.id })
  book.done(first.id)
  assert.equal(add('mine, worse', { watcherId: 'wb', replaces: mine.id }).sameAs, null)
  assert.deepEqual(notes, ['first', 'mine, worse'])
})
