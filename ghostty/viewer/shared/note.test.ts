import assert from 'node:assert/strict'
import { test } from 'node:test'

import { type Note, TONE_COLOR, expireNotes } from './note.ts'

test('a note goes after its time unless a newer one replaced it', t => {
  t.mock.timers.enable({ apis: ['setTimeout'] })
  const holder: { note: Note | null } = { note: { text: 'Saved', tone: 'ok' } }
  let draws = 0
  const expire = expireNotes(holder, () => draws++, 1000)
  expire()
  t.mock.timers.tick(500)
  const newer: Note = { text: 'Failed', tone: 'bad' }
  holder.note = newer
  expire()
  t.mock.timers.tick(600)
  assert.equal(holder.note, newer, 'the first one’s timer leaves the newer note')
  t.mock.timers.tick(500)
  assert.equal(holder.note, null)
  assert.equal(draws, 1)
})

test('every tone has a colour', () => {
  for (const tone of ['ok', 'working', 'warn', 'bad', 'sub'] as const) assert.match(TONE_COLOR[tone], /./)
})
