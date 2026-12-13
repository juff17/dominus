import assert from 'node:assert/strict'
import { mkdtempSync, readdirSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { test } from 'node:test'

import { DraftRefused, addNote, current, draftOf, draftStore, editByUser, filedOk, filedRefused, isUnseen, newDraft, openNotes, saveByAgent, seen, startFiling } from './drafts.ts'

const NOW = 1_800_000_000_000
const board = { id: '3', name: 'TB board', project: '' }
const fresh = () => newDraft({ provider: 'jira', board, ask: '  gates show their wait  ', repo: '/r', skill: 'dominus:ticket-write', images: ['/i/1.png'] }, NOW, 'dabcdef123')

const refused = (fn: () => unknown, code: string) =>
  assert.throws(fn, (e: unknown) => {
    assert.ok(e instanceof DraftRefused)
    assert.equal(e.code, code)
    return true
  })

test('a new draft is being written, with no version yet', () => {
  const d = fresh()
  assert.equal(d.state, 'writing')
  assert.equal(d.ask, 'gates show their wait')
  assert.equal(current(d), null)
})

test("the agent's first save makes v1 ready and unseen; opening it marks it seen", () => {
  const d = saveByAgent(fresh(), { title: ' [dominus]  Gates show their wait ', body: '## User Story\r\n\r\nAs a user…', version: 0, why: 'first draft' }, NOW + 1)
  assert.equal(d.state, 'ready')
  assert.deepEqual(current(d), { n: 1, by: 'agent', at: NOW + 1, title: '[dominus] Gates show their wait', body: '## User Story\n\nAs a user…', why: 'first draft' })
  assert.ok(isUnseen(d))
  assert.ok(!isUnseen(seen(d)))
})

test('a save on a stale version is refused, so the agent keeps the user’s edit', () => {
  const v1 = saveByAgent(fresh(), { title: 'T', body: 'b', version: 0 }, NOW)
  const v2 = editByUser(v1, { body: 'mine', version: 1 }, NOW + 1)
  assert.equal(current(v2)?.by, 'you')
  assert.equal(current(v2)?.title, 'T')
  refused(() => saveByAgent(v2, { title: 'T', body: 'theirs', version: 1 }, NOW + 2), 'stale')
  assert.equal(current(saveByAgent(v2, { title: 'T', body: 'mine+', version: 2 }, NOW + 2))?.n, 3)
})

test('a note sends the draft to revising until a save answers it', () => {
  const v1 = saveByAgent(fresh(), { title: 'T', body: 'b', version: 0 }, NOW)
  const { draft, note } = addNote(v1, ' split it ', ' the second bullet ', NOW + 1)
  assert.equal(draft.state, 'revising')
  assert.equal(note.text, 'split it')
  assert.equal(note.quote, 'the second bullet')
  refused(() => saveByAgent(draft, { title: 'T', body: 'b2', version: 1, answering: ['nope'] }, NOW + 2), 'invalid')
  const v2 = saveByAgent(draft, { title: 'T', body: 'b2', version: 1, answering: [note.id], reply: 'split' }, NOW + 2)
  assert.equal(v2.state, 'ready')
  assert.deepEqual(openNotes(v2), [])
  assert.deepEqual(v2.notes[0].answered, { at: NOW + 2, version: 2, reply: 'split' })
})

test('an edit with only fields keeps the version, and a refused draft is ready again', () => {
  const v1 = filedRefused(saveByAgent(fresh(), { title: 'T', body: 'b', version: 0 }, NOW), 'Component is required', NOW)
  const e = editByUser(v1, { fields: { components: ['10', '10'], labels: ['ui'] }, version: 1 }, NOW + 1)
  assert.equal(e.state, 'ready')
  assert.equal(current(e)?.n, 1)
  assert.deepEqual(e.fields, { components: ['10'], labels: ['ui'] })
  refused(() => editByUser(v1, { fields: { labels: ['two words'] }, version: 1 }, NOW), 'invalid')
})

test('a filed draft refuses every change', () => {
  const v1 = saveByAgent(fresh(), { title: 'T', body: 'b', version: 0 }, NOW)
  refused(() => startFiling(v1, 0, NOW), 'stale')
  const f = filedOk(startFiling(v1, 1, NOW), { key: 'TB-71', url: 'u', at: NOW, attached: 1 })
  assert.equal(f.state, 'filed')
  refused(() => editByUser(f, { body: 'x', version: 1 }, NOW), 'filed')
  refused(() => addNote(f, 'x', undefined, NOW), 'filed')
  refused(() => saveByAgent(f, { title: 'T', body: 'x', version: 1 }, NOW), 'filed')
})

test('the store keeps drafts as files, skips bad ones, and a draft caught filing comes back refused', () => {
  const dir = mkdtempSync(join(tmpdir(), 'drafts-'))
  const s = draftStore(dir)
  const d = saveByAgent(fresh(), { title: 'T', body: 'b', version: 0 }, NOW)
  s.put({ ...d, state: 'filing' })
  writeFileSync(join(dir, 'junk.json'), '{"id":"../x"}')
  const again = draftStore(dir)
  assert.equal(again.all().length, 1)
  assert.equal(again.get(d.id)?.state, 'refused')
  assert.deepEqual(draftOf(JSON.parse(JSON.stringify(d))), d)
  again.remove(d.id)
  assert.deepEqual(readdirSync(dir).sort(), ['junk.json'])
})
