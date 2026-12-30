import assert from 'node:assert/strict'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { after, test } from 'node:test'
import { logger } from '../../core/log.ts'
import type { LogLine } from '../../core/logline.ts'
import { type NewReport, type ReportNews, reportBook } from './reports.ts'

const dirs: string[] = []
after(() => dirs.forEach(d => rmSync(d, { recursive: true, force: true })))
function setup() {
  const dir = mkdtempSync(join(tmpdir(), 'reports-'))
  dirs.push(dir)
  const notes: string[] = []
  const edits: string[][] = []
  const drops: string[] = []
  const gone = new Set<string>()
  const book = reportBook({ now: () => 1_000_000, log: logger('logs'), dir, note: r => `n${notes.push(r.title)}`, editNote: (id, r) => !gone.has(id) && edits.push([id, r.title]) > 0, dropNote: id => void drops.push(id) })
  const add = (title: string, o: Partial<NewReport> = {}) => book.add({ watcherId: 'wa', watcher: 'A', kind: 'needs_you', title, why: '', next: '', services: [], lines: [], sameAs: null, ...o })
  const update = (id: string, o: Partial<ReportNews> = {}) => book.update(id, { watcherId: 'wa', news: 'more', services: [], lines: [], ...o })
  return { book, add, update, notes, edits, drops, gone, dir }
}

const line = (ref: string, at: number): LogLine => ({ ref, at, place: 'p', pod: 'p', short: 'p', container: 'c', level: 'error', text: ref, kind: 'line', head: null })

test('an update keeps the report, its card and its note, and adds what is new', () => {
  const { book, add, update, notes, edits } = setup()
  const first = add('API down', { services: ['a'], lines: [line('L1', 1)] })
  const other = add('customers hit', { watcherId: 'wb', sameAs: first.id })
  book.seen(first.id)
  const next = update(first.id, { news: 'Orders fail too', services: ['a', 'b'], lines: [line('L1', 1), line('L2', 2)] })
  assert.deepEqual([next.id, next.at, next.state, next.isSeen, next.title], [first.id, first.at, 'open', false, 'API down'])
  assert.deepEqual([next.services, next.lines.map(l => l.ref), next.updates.map(u => u.text)], [['a', 'b'], ['L1', 'L2'], ['Orders fail too']])
  assert.equal(book.get(other.id)?.sameAs, first.id)
  assert.deepEqual([notes, edits], [['API down'], [['n1', 'API down']]])
  book.done(first.id)
  assert.deepEqual(book.open(), [])
})

test('an update that starts to need the user leaves a note, and one that stops takes it away', () => {
  const { add, update, notes, drops } = setup()
  const r = add('slow', { kind: 'worth_knowing' })
  update(r.id, { kind: 'needs_you', title: 'down' })
  assert.deepEqual([notes, drops], [['down'], []])
  assert.equal(update(r.id, { kind: 'worth_knowing', news: 'It recovered' }).note, '')
  assert.deepEqual(drops, ['n1'])
})

test('an update that still needs the user leaves a new note when the first one has expired', () => {
  const { book, add, update, notes, edits, gone } = setup()
  const r = add('API down')
  gone.add('n1')
  update(r.id, { title: 'API and orders down' })
  assert.deepEqual([notes, edits, book.get(r.id)?.note], [['API down', 'API and orders down'], [], 'n2'])
  update(r.id, { title: 'All down' })
  assert.deepEqual([notes.length, edits], [2, [['n2', 'All down']]])
})

test('when one report on a card recovers, another that still needs the user takes over the note', () => {
  const { book, add, update, notes, drops } = setup()
  const first = add('API down')
  const other = add('customers hit', { watcherId: 'wb', sameAs: first.id })
  update(first.id, { kind: 'worth_knowing', news: 'It recovered' })
  assert.deepEqual([notes, drops, book.get(other.id)?.note], [['API down', 'customers hit'], ['n1'], 'n2'])
})

test('a report takes updates only from its own watcher, and only while it is open', () => {
  const { book, add, update } = setup()
  const r = add('first')
  assert.throws(() => update('r99'), /There is no report r99/)
  assert.throws(() => update(r.id, { watcherId: 'wb' }), /another watcher/)
  book.done(r.id)
  assert.throws(() => update(r.id), /closed: if it is happening again, send a new report/)
})

test('a watcher can not tie a separate event to its own report', () => {
  const { add } = setup()
  const r = add('outage')
  assert.throws(() => add('bad rows', { sameAs: r.id }), /your own report/)
})

test('only the newest 20 updates and 10 lines are kept, and they survive a restart', () => {
  const { add, update, dir } = setup()
  const r = add('outage')
  for (let i = 1; i <= 25; i++) update(r.id, { news: `n${i}`, lines: [line(`L${i}`, i)] })
  const again = reportBook({ now: () => 1_000_000, log: logger('logs'), dir, note: () => '', editNote: () => true, dropNote: () => {} }).get(r.id)
  assert.deepEqual([again?.updates.length, again?.updates[0]?.text, again?.updates.at(-1)?.text, again?.lines[0]?.ref], [20, 'n6', 'n25', 'L16'])
})

test('what needs the user is told once for a cause, even when its first report did not need them', () => {
  const { add, notes } = setup()
  const first = add('odd', { kind: 'worth_knowing' })
  add('now it matters', { watcherId: 'wb', sameAs: first.id })
  add('the same again', { watcherId: 'wc', sameAs: first.id })
  assert.deepEqual(notes, ['now it matters'])
})

test('a note the user dismissed stays gone through updates, a restart and another watcher’s report on the cause', () => {
  const { book, add, update, notes, dir } = setup()
  const r = add('API down')
  book.dismissed('n1')
  update(r.id, { title: 'API and orders down' })
  add('customers hit', { watcherId: 'wb', sameAs: r.id })
  assert.deepEqual(notes, ['API down'])
  const again = reportBook({ now: () => 1_000_000, log: logger('logs'), dir, note: x => `n${notes.push(x.title)}`, editNote: () => false, dropNote: () => {} })
  again.update(r.id, { watcherId: 'wa', news: 'more', services: [], lines: [] })
  assert.deepEqual(notes, ['API down'])
})

test('a cause whose note was dismissed stays quiet for another watcher when the first one says it recovered', () => {
  const { book, add, update, notes } = setup()
  const r = add('API down')
  book.dismissed('n1')
  add('customers hit', { watcherId: 'wb', sameAs: r.id })
  update(r.id, { kind: 'worth_knowing', news: 'It recovered' })
  assert.deepEqual(notes, ['API down'])
})

test('a report whose note was dismissed is told again only once it recovered and then needs the user anew', () => {
  const { book, add, update, notes, drops } = setup()
  const r = add('API down')
  book.dismissed('n1')
  update(r.id, { kind: 'worth_knowing', news: 'It recovered' })
  assert.deepEqual([notes, drops], [['API down'], []])
  update(r.id, { kind: 'needs_you', title: 'API down again' })
  assert.deepEqual(notes, ['API down', 'API down again'])
})
