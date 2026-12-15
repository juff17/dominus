import assert from 'node:assert/strict'
import { test } from 'node:test'

import type { Draft } from './draft-model.ts'
import { historyOf, madeBy, nextMajor, nextMinor, threadsOf } from './draft-threads.ts'

const version = (n: number, label: string, at: number, why = '', by: 'agent' | 'you' = 'agent'): Draft['versions'][number] => ({ n, label, by, at, why, from: n - 1 })
const note = (id: string, at: number, o: Partial<Draft['notes'][number]> = {}): Draft['notes'][number] => ({ id, at, text: id, ...o })

const d = {
  version: 4,
  versions: [version(1, '1', 10, 'first draft'), version(2, '2', 30), version(3, '2.1', 50), version(4, '2.2', 70, 'fix')],
  notes: [
    note('n1', 20, { answered: { at: 30, version: 2, reply: 'added' } }),
    note('n2', 40, { replyTo: 'n1', answered: { at: 50, version: 3, reply: 'shorter' } }),
    note('n3', 60, { replyTo: 'v1', answered: { at: 70, version: 4, reply: '' } }),
    note('n4', 80, { replyTo: 'n1' }),
  ],
}

const forked = {
  version: 4,
  versions: [version(1, '1', 10, 'first draft'), version(2, '2', 30), version(3, '1.1', 50), version(4, '3', 70)],
  notes: [
    note('n1', 20, { answered: { at: 30, version: 2, reply: 'enhanced' } }),
    note('n2', 40, { replyTo: 'v1', answered: { at: 50, version: 3, reply: 'shorter' } }),
    note('n3', 60, { answered: { at: 70, version: 4, reply: 'table' } }),
  ],
}

test('replies join the thread of the note or version they answer, in order', () => {
  const threads = threadsOf(d)
  assert.deepEqual(threads.map(t => [t.id, t.says.map(s => [s.who, s.text, s.made?.label ?? ''])]), [
    ['v1', [['Agent', 'first draft', '1'], ['You', 'n3', ''], ['Agent', 'fix', '2.2']]],
    ['n1', [['You', 'n1', ''], ['Agent', 'added', '2'], ['You', 'n2', ''], ['Agent', 'shorter', '2.1'], ['You', 'n4', '']]],
  ])
  assert.equal(threads[1].says.at(-1)?.tail, 'waiting for the agent')
  assert.equal(madeBy(threads, 3)?.text, 'shorter')
})

test('an answer that made no version names none, and keeps the thread of the version it was given on', () => {
  const threads = threadsOf({ version: 1, versions: [version(1, '1', 10, 'is it right?')], notes: [note('n1', 20, { replyTo: 'v1', answered: { at: 30, version: 1, reply: 'kept' } })] })
  assert.deepEqual(threads.map(t => t.says.map(s => [s.text, s.made?.label ?? ''])), [[['is it right?', '1'], ['n1', ''], ['kept', '']]])
})

test('the history nests minor versions under their major one, newest first', () => {
  assert.deepEqual(historyOf([...d.versions, version(5, '3', 90)]).map(g => [g.major.label, g.minors.map(m => m.label)]), [['3', []], ['2', ['2.2', '2.1']], ['1', []]])
  assert.deepEqual([nextMajor([]), nextMajor(d.versions), nextMajor(forked.versions)], [1, 3, 4])
  assert.deepEqual([nextMinor(forked.versions, '1'), nextMinor(forked.versions, '1.1'), nextMinor(forked.versions, '2')], ['1.2', '1.2', '2.1'])
  assert.deepEqual(historyOf(forked.versions).map(g => [g.major.label, g.minors.map(m => m.label)]), [['3', []], ['2', []], ['1', ['1.1']]])
})

const lines = (o: Pick<Draft, 'notes' | 'versions' | 'version'>, at: number): string[] => threadsOf(o, at).flatMap(t => t.says).map(x => `${x.who}: ${x.text}${x.made ? ` (made v${x.made.label})` : x.tail ? ` (${x.tail})` : ''}`)

test('each version shows the notes as they stood when it was saved', () => {
  const v1 = ['Agent: first draft (made v1)']
  const v2 = [...v1, 'You: n1', 'Agent: added (made v2)']
  assert.deepEqual(lines(d, 1), v1)
  assert.deepEqual(lines(d, 2), v2)
  assert.deepEqual(lines(d, 3), [...v2, 'You: n2', 'Agent: shorter (made v2.1)'])
})

test('a note still open when a version was saved shows there without its later reply', () => {
  const open = { version: 3, versions: [version(1, '1', 10, 'first draft'), version(2, '2', 20, 'added links'), version(3, '3', 30)], notes: [note('n1', 15, { answered: { at: 30, version: 3, reply: 'done' } }), note('n2', 16, { replyTo: 'v1', answered: { at: 25, version: 2, reply: 'kept' } })] }
  assert.deepEqual(lines(open, 1), ['Agent: first draft (made v1)'])
  assert.deepEqual(lines(open, 2), ['Agent: first draft (made v1)', 'You: n2 (answered later)', 'You: n1 (answered in v3)', 'Agent: added links (made v2)'])
})

test('a thread takes a reply only on the version it belongs to', () => {
  const on = (o: typeof forked, n: number) => threadsOf(o, n).map(t => [t.id, t.canReply])
  assert.deepEqual(on(forked, 1), [['v1', true]])
  assert.deepEqual(on(forked, 2), [['v1', false], ['n1', true]])
  assert.deepEqual(on(forked, 3), [['v1', true]])
  assert.deepEqual(on(forked, 4), [['v1', false], ['n1', false], ['n3', true]])
})

test('a version made from v1 after v2 leaves out the notes of v2', () => {
  assert.deepEqual(lines(forked, 3), ['Agent: first draft (made v1)', 'You: n2', 'Agent: shorter (made v1.1)'])
  assert.deepEqual(lines(forked, 2), ['Agent: first draft (made v1)', 'You: n1', 'Agent: enhanced (made v2)'])
})

test('a note sent from v1 while v2 exists waits on v1', () => {
  const o = { version: 1, versions: forked.versions.slice(0, 2), notes: [forked.notes[0], note('n2', 40, { replyTo: 'v1' })] }
  assert.deepEqual(lines(o, 1), ['Agent: first draft (made v1)', 'You: n2 (waiting for the agent)'])
})
