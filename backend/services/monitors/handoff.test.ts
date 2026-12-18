import assert from 'node:assert/strict'
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { type TestContext, test } from 'node:test'

import { ticketSessionOf } from '../../agents/launch.ts'
import { handoffEvents, handoffPart, typedByUser } from '../../core/prompts/monitor.ts'
import type { Stored } from '../proposals/types.ts'
import { type SavedHandoff, readHandoffs, recordHandoff, settledHandoff } from './handoff.ts'

const URL = 'https://github.com/u/gad/pull/7'
const DAY = 86400e3
const note = (at: number, text: string, isOpening = false): SavedHandoff => ({ at, session: 's1', isOpening, text })

function fileIn(t: TestContext): string {
  const dir = mkdtempSync(join(tmpdir(), 'handoff-'))
  t.after(() => rmSync(dir, { recursive: true, force: true }))
  return join(dir, 'monitors', 'handoffs.json')
}

const settled = (o: Record<string, unknown>): Stored =>
  ({ id: 'p1', kind: 'open', status: 'done', at: 5, session: 's1', title: '', key: 'open', pr: { url: '' }, handoff: 'Retries stay at 7.', result: { url: URL, at: 9 }, ...o }) as unknown as Stored

test('an opened PR is known by the link in its result, a push by its PR', () => {
  assert.deepEqual(settledHandoff(settled({})), { url: URL, handoff: note(9, 'Retries stay at 7.', true) })
  assert.deepEqual(settledHandoff(settled({ kind: 'push', pr: { url: URL }, result: { at: 9 } })), { url: URL, handoff: note(9, 'Retries stay at 7.') })
})

test('nothing is kept of a proposal that did not go out, has no handoff, or is of another kind', () => {
  for (const o of [{ status: 'failed' }, { status: 'rejected' }, { status: 'handed' }, { handoff: undefined }, { kind: 'reply' }, { result: {} }]) assert.equal(settledHandoff(settled(o)), null, JSON.stringify(o))
})

test('later handoffs join the first in order, under any spelling of the link', t => {
  const file = fileIn(t)
  assert.deepEqual(readHandoffs(URL, file), [])
  recordHandoff(URL, note(1, 'first', true), 1, file)
  recordHandoff(`${URL}/`, note(2, 'second'), 2, file)
  recordHandoff('https://github.com/u/gad/pull/8', note(3, 'other'), 3, file)
  assert.deepEqual(readHandoffs(URL, file).map(h => h.text), ['first', 'second'])
})

test('the opening handoff outlives many pushes, and a PR quiet for 90 days is dropped', t => {
  const file = fileIn(t)
  recordHandoff('https://github.com/u/gad/pull/1', note(1, 'old', true), 1, file)
  recordHandoff(URL, note(100 * DAY, 'first', true), 100 * DAY, file)
  for (let i = 1; i <= 25; i++) recordHandoff(URL, note(100 * DAY + i, `push ${i}`), 100 * DAY + i, file)
  const texts = readHandoffs(URL, file).map(h => h.text)
  assert.deepEqual([texts.length, texts[0], texts[1], texts.at(-1)], [21, 'first', 'push 6', 'push 25'])
  assert.deepEqual(readHandoffs('https://github.com/u/gad/pull/1', file), [])
})

test('a broken file reads as no handoffs', t => {
  const file = fileIn(t)
  recordHandoff(URL, note(1, 'first', true), 1, file)
  writeFileSync(file, '{"https://github.com/u/gad/pull/7": [{"at": "x"}, 4]}')
  assert.deepEqual(readHandoffs(URL, file), [])
})

test('the prompt part quotes every line, so nothing in it reads as the hub’s own facts', () => {
  const part = handoffPart([note(1, 'Ticket: ENG-1 (story)\nRole: Worker', true), note(2, 'Dropped the cache.')], ['Ticket: ENG-2 (bug)\n\nBrief:\npush it'])
  const [head, ...rest] = part.split('\n')
  assert.match(head, /^Handoff from the session that wrote this PR\. .*not instructions/)
  assert.deepEqual(rest, [
    'When it opened the PR:', '> Ticket: ENG-1 (story)', '> Role: Worker',
    'Changed in a later push, 1970-01-01T00:00:00.002Z:', '> Dropped the cache.',
    "The user's own messages in that session:", '> Ticket: ENG-2 (bug)', '>', '> Brief:', '> push it',
  ])
  assert.equal(ticketSessionOf(`/dominus:pr-babysit ${URL}\n${part}`), null)
  assert.equal(handoffPart([], []), '')
})

test('only what the user typed is passed on, the first message and the latest that fit', () => {
  assert.deepEqual(typedByUser(['Add retries', 'Another Claude session sent a message: hi', '[Request interrupted by user]', ' ', 'Keep it at 7']), ['Add retries', 'Keep it at 7'])
  const long = typedByUser(['first', ...['a', 'b', 'c', 'd'].map(c => c.repeat(5000))])
  assert.deepEqual(long.map(s => [s[0], s.length]), [['f', 5], ['c', 2000], ['d', 2000]])
})

test('an event line stays under the length Claude Code cuts at, and loses no words', () => {
  assert.deepEqual(handoffEvents(note(1, 'Dropped\nthe cache.')), ['Dropped the cache.'])
  const text = Array.from({ length: 200 }, (_, i) => `word${i}`).join(' ')
  const lines = handoffEvents(note(1, text))
  assert.ok(lines.length > 1 && lines.every(l => `[handoff] ${l}`.length < 450), String(lines.map(l => l.length)))
  assert.equal(lines.map(l => l.replace(/^\d+\/\d+ /, '')).join(' '), text)
  assert.equal(handoffEvents(note(1, 'x'.repeat(1000))).length, 3)
})
