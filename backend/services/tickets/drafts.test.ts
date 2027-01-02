import assert from 'node:assert/strict'
import { mkdtempSync, readdirSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { test } from 'node:test'

import { DraftRefused, addNote, current, currentLabel, draftOf, draftStore, editByUser, filedOk, filedRefused, isUnseen, labelsOf, newDraft, openNotes, readByWriter, saveByAgent, seen, startFiling, withWriter } from './drafts.ts'

const NOW = 1_800_000_000_000
const board = { id: '3', name: 'AB board', project: '' }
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
  const { draft, note } = addNote(v1, { text: ' split it ', quote: ' the second bullet ' }, NOW + 1)
  assert.equal(draft.state, 'revising')
  assert.equal(note.text, 'split it')
  assert.equal(note.quote, 'the second bullet')
  refused(() => saveByAgent(draft, { title: 'T', body: 'b2', version: 1, answering: ['nope'] }, NOW + 2), 'invalid')
  const v2 = saveByAgent(draft, { title: 'T', body: 'b2', version: 1, answering: [note.id], reply: 'split' }, NOW + 2)
  assert.equal(v2.state, 'ready')
  assert.deepEqual(openNotes(v2), [])
  assert.deepEqual(v2.notes[0].answered, { at: NOW + 2, version: 2, reply: 'split' })
})

test('a save that answers only replies makes a minor version, and anything else a major one', () => {
  let d = saveByAgent(fresh(), { title: 'T', body: 'b', version: 0, why: 'first draft' }, NOW)
  const say = (text: string, replyTo?: string) => {
    const r = addNote(d, { text, replyTo }, NOW + 1)
    d = r.draft
    return r.note.id
  }
  const save = (body: string, ...answering: string[]) => {
    d = saveByAgent(d, { title: 'T', body, version: current(d)?.n ?? 0, answering, reply: 'done' }, NOW + 2)
  }
  save('b1', say('shorter', 'v1'))
  assert.equal(currentLabel(d), '1.1')
  const root = say('add the drawer')
  save('b2', root)
  const first = say('say who approves', root)
  save('b3', first)
  const second = say('short form', first)
  assert.equal(d.notes.at(-1)?.replyTo, root)
  save('b4', second)
  save('b5', say('and this', root), say('a new thing'))
  save('b6', say('same thread', root))
  d = editByUser(d, { body: 'mine', version: 7 }, NOW + 3)
  assert.deepEqual(labelsOf(d.versions), ['1', '1.1', '2', '2.1', '2.2', '3', '3.1', '4'])
  assert.deepEqual(d.versions.map(v => v.n), [1, 2, 3, 4, 5, 6, 7, 8])
  assert.deepEqual(draftOf(JSON.parse(JSON.stringify(d))), d)
})

test('a reply answered with the same title and body makes no version', () => {
  const v1 = saveByAgent(fresh(), { title: 'T', body: 'b', version: 0, why: 'is it right?' }, NOW)
  const { draft, note } = addNote(v1, { text: 'yes', replyTo: 'v1' }, NOW + 1)
  const d = saveByAgent(draft, { title: 'T', body: 'b', version: 1, answering: [note.id], reply: 'kept it' }, NOW + 2)
  assert.equal(d.state, 'ready')
  assert.equal(d.versions.length, 1)
  assert.deepEqual(d.notes[0].answered, { at: NOW + 2, version: 1, reply: 'kept it' })
})

test('a thread takes replies only on its own version, and a reply from v1 makes v1.1 after v2 exists', () => {
  const v1 = saveByAgent(fresh(), { title: 'T', body: 'one', version: 0, why: 'first draft' }, NOW)
  const asked = addNote(v1, { text: 'enhance it' }, NOW + 1)
  const v2 = saveByAgent(asked.draft, { title: 'T2', body: 'two', version: 1, answering: [asked.note.id] }, NOW + 2)
  refused(() => addNote(v2, { text: 'x', replyTo: 'v1' }, NOW + 3), 'invalid')
  refused(() => addNote(v2, { text: 'x', replyTo: asked.note.id, version: 1 }, NOW + 3), 'invalid')
  refused(() => addNote(v2, { text: 'x', version: 9 }, NOW + 3), 'invalid')

  const back = addNote(v2, { text: 'shorter', replyTo: 'v1', version: 1 }, NOW + 3)
  assert.deepEqual([currentLabel(back.draft), current(back.draft)?.body], ['1', 'one'])
  assert.deepEqual(draftOf(JSON.parse(JSON.stringify(back.draft))), back.draft)
  refused(() => addNote(back.draft, { text: 'x', version: 2 }, NOW + 4), 'revising')
  refused(() => saveByAgent(back.draft, { title: 'T', body: 'x', version: 2 }, NOW + 4), 'stale')
  const minor = saveByAgent(back.draft, { title: 'T', body: 'on', version: 1, answering: [back.note.id] }, NOW + 4)
  assert.deepEqual(labelsOf(minor.versions), ['1', '2', '1.1'])
  assert.deepEqual([currentLabel(minor), current(minor)?.from, minor.head], ['1.1', 1, undefined])

  const more = addNote(minor, { text: 'add a table' }, NOW + 5)
  const v3 = saveByAgent(more.draft, { title: 'T', body: 'on + table', version: 3, answering: [more.note.id] }, NOW + 6)
  assert.deepEqual(labelsOf(v3.versions), ['1', '2', '1.1', '3'])
  const again = addNote(v3, { text: 'and this', replyTo: 'v1', version: 1 }, NOW + 7)
  const v12 = saveByAgent(again.draft, { title: 'T', body: 'o', version: 1, answering: [again.note.id] }, NOW + 8)
  assert.deepEqual(labelsOf(v12.versions), ['1', '2', '1.1', '3', '1.2'])
  assert.deepEqual(draftOf(JSON.parse(JSON.stringify(v12))), v12)
})

test('an answer with no change stays on the version it was asked from, and your edit there makes the next major one', () => {
  const v1 = saveByAgent(fresh(), { title: 'T', body: 'one', version: 0, why: 'first draft' }, NOW)
  const v2 = editByUser(v1, { body: 'two', version: 1 }, NOW + 1)
  const { draft, note } = addNote(v2, { text: 'why?', replyTo: 'v1', version: 1 }, NOW + 2)
  const kept = saveByAgent(draft, { title: 'T', body: 'one', version: 1, answering: [note.id], reply: 'because' }, NOW + 3)
  assert.deepEqual([kept.versions.length, currentLabel(kept)], [2, '1'])
  const v3 = editByUser(kept, { body: 'three', version: 1 }, NOW + 4)
  assert.deepEqual([currentLabel(v3), current(v3)?.n, current(v3)?.from, v3.head], ['3', 3, 1, undefined])
})

test('a reply to a note or version that is not there is refused', () => {
  const v1 = saveByAgent(fresh(), { title: 'T', body: 'b', version: 0 }, NOW)
  const v2 = editByUser(v1, { body: 'mine', version: 1 }, NOW + 1)
  for (const gone of ['nope', 'v2', 'v9']) refused(() => addNote(v2, { text: 'x', replyTo: gone }, NOW + 2), 'invalid')
})

test('an edit with only fields keeps the version, and a refused draft is ready again', () => {
  const v1 = filedRefused(saveByAgent(fresh(), { title: 'T', body: 'b', version: 0 }, NOW), 'tracker', 'Component is required', NOW)
  const e = editByUser(v1, { fields: { components: ['10', '10'], labels: ['ui'] }, version: 1 }, NOW + 1)
  assert.equal(e.state, 'ready')
  assert.equal(current(e)?.n, 1)
  assert.deepEqual(e.fields, { components: ['10'], labels: ['ui'] })
  refused(() => editByUser(v1, { fields: { labels: ['two words'] }, version: 1 }, NOW), 'invalid')
})

test('a refused draft whose note is still open goes back to revising when you change it', () => {
  const { draft } = addNote(saveByAgent(fresh(), { title: 'T', body: 'b', version: 0 }, NOW), { text: 'split it' }, NOW)
  const no = filedRefused(draft, 'tracker', 'Component is required', NOW)
  assert.equal(editByUser(no, { fields: { components: ['10'] }, version: 1 }, NOW).state, 'revising')
  assert.equal(editByUser(no, { body: 'mine', version: 1 }, NOW).state, 'revising')
})

test('a ticket that may already be in Jira keeps its warning through notes, saves, a restart and a try that fails, until it is filed', () => {
  const v1 = saveByAgent(fresh(), { title: 'T', body: 'b', version: 0 }, NOW)
  const by = (d: typeof v1) => [d.state, d.refused?.by]
  for (const why of ['unsure', 'stopped'] as const) {
    const asked = addNote(filedRefused(startFiling(v1, 1, NOW), why, 'timed out after 20 s', NOW), { text: 'shorten it' }, NOW + 1)
    assert.deepEqual(by(asked.draft), ['revising', why])
    const same = saveByAgent(asked.draft, { title: 'T', body: 'b', version: 1, answering: [asked.note.id] }, NOW + 2)
    const v2 = saveByAgent(asked.draft, { title: 'T', body: 's', version: 1, answering: [asked.note.id] }, NOW + 2)
    assert.deepEqual([by(same), by(v2)], [['ready', why], ['ready', why]])
    assert.deepEqual(by(draftOf(JSON.parse(JSON.stringify(v2))) ?? v1), ['ready', why])
    assert.deepEqual(by(filedOk(startFiling(v2, 2, NOW + 3), { key: 'AB-1', url: '', at: NOW, attached: 0 })), ['filed', undefined])
    const again = filedRefused(startFiling(v2, 2, NOW + 3), 'tracker', 'HTTP 429', NOW + 4)
    assert.deepEqual([by(again), again.refused?.err], [['refused', why], 'HTTP 429'])
  }
  const told = addNote(filedRefused(v1, 'tracker', 'Component is required', NOW), { text: 'set it' }, NOW + 1)
  assert.deepEqual(by(told.draft), ['revising', undefined], 'a plain refusal is over once the user acts on it')
})

test('a new type ends a refusal over fields of the old one, and not one that may have filed the ticket', () => {
  const v1 = saveByAgent(fresh(), { title: 'T', body: 'b', version: 0, fields: { type: 'Story' } }, NOW)
  const refusedBy = (by: 'tracker' | 'unsure') => editByUser(filedRefused(v1, by, 'Squad is required', NOW, ['customfield_1']), { version: 1, fields: { type: 'Bug' } }, NOW + 1)
  assert.deepEqual([refusedBy('tracker').state, refusedBy('tracker').refused], ['ready', undefined])
  assert.deepEqual([refusedBy('unsure').state, refusedBy('unsure').refused?.by], ['ready', 'unsure'])
})

test('a writer whose start ends after its draft is filed is marked to close', () => {
  const saved = saveByAgent(fresh(), { title: 'T', body: 'b', version: 0 }, NOW)
  const link = { name: 'draft-t', at: NOW, jobId: 'job2' }
  assert.deepEqual(withWriter(filedOk(saved, { key: 'AB-1', url: '', at: NOW, attached: 0 }, true), link).closing, [link])
  assert.deepEqual(withWriter(saved, link).closing, [])
})

test('a filed draft refuses every change', () => {
  const v1 = saveByAgent(fresh(), { title: 'T', body: 'b', version: 0 }, NOW)
  refused(() => startFiling(v1, 0, NOW), 'stale')
  const f = filedOk(startFiling(v1, 1, NOW), { key: 'AB-71', url: 'u', at: NOW, attached: 1 })
  assert.equal(f.state, 'filed')
  refused(() => editByUser(f, { body: 'x', version: 1 }, NOW), 'filed')
  refused(() => addNote(f, { text: 'x' }, NOW), 'filed')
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
  assert.equal(again.get(d.id)?.refused?.by, 'stopped')
  assert.deepEqual(draftOf(JSON.parse(JSON.stringify(d))), d)
  again.remove(d.id)
  assert.deepEqual(readdirSync(dir).sort(), ['junk.json'])
})

test('custom fields merge by id, an empty one goes back to its default, and they survive a restart', () => {
  const v1 = saveByAgent(fresh(), { title: 'T', body: 'b', version: 0, fields: { custom: { customfield_1: 'a', customfield_2: '7' } } }, NOW)
  const picked = editByUser(v1, { fields: { custom: { customfield_2: 'none' } }, version: 1 }, NOW)
  assert.deepEqual(picked.fields.custom, { customfield_1: 'a', customfield_2: 'none' })
  assert.deepEqual(draftOf(JSON.parse(JSON.stringify(picked)))?.fields.custom, { customfield_1: 'a', customfield_2: 'none' })
  const back = editByUser(picked, { fields: { custom: { customfield_1: '', customfield_2: '' } }, version: 1 }, NOW)
  assert.equal(back.fields.custom, undefined)
})

test('a field the user changes stops the writer’s older one, whatever else it saves, until it reads or saves', () => {
  const v1 = saveByAgent(fresh(), { title: 'T', body: 'b', version: 0, fields: { type: 'Story', priority: '3', custom: { customfield_1: 'a' } } }, NOW)
  const save = (fields?: Parameters<typeof saveByAgent>[1]['fields']) => ({ title: 'T', body: 'b2', version: 1, ...(fields ? { fields } : {}) })
  const typed = editByUser(v1, { fields: { type: 'Bug' }, version: 1 }, NOW + 1)
  const custom = editByUser(typed, { fields: { custom: { customfield_1: 'b' } }, version: 1 }, NOW + 2)
  refused(() => saveByAgent(custom, save({ type: 'Story' }), NOW + 3), 'stale')
  refused(() => saveByAgent(custom, save({ custom: { customfield_1: 'a' } }), NOW + 3), 'stale')
  const kept = draftOf(JSON.parse(JSON.stringify(custom)))
  assert.ok(kept)
  refused(() => saveByAgent(kept, save({ type: 'Story' }), NOW + 3), 'stale')
  for (const fields of [undefined, { priority: '2' }, { type: 'Bug', custom: { customfield_1: 'b', customfield_2: 'x' } }]) assert.equal(saveByAgent(custom, save(fields), NOW + 3).fields.type, 'Bug')
  const saved = saveByAgent(custom, save(), NOW + 3)
  assert.equal(saveByAgent(saved, { ...save({ type: 'Story' }), version: 2 }, NOW + 4).fields.type, 'Story')
  assert.equal(saveByAgent(readByWriter(custom), save({ type: 'Story' }), NOW + 3).fields.type, 'Story')
  assert.equal(readByWriter(saved), saved)
})

test('a plain refusal is over once the user changes the text, or each field it named', () => {
  const v1 = saveByAgent(fresh(), { title: 'T', body: 'b', version: 0 }, NOW)
  const shown = (d: typeof v1) => [d.state, d.refused?.fields]
  const no = filedRefused(v1, 'tracker', 'Component is required', NOW)
  assert.deepEqual(shown(editByUser(no, { body: 'mine', version: 1 }, NOW)), ['ready', undefined])
  assert.equal(editByUser(no, { body: 'mine', version: 1 }, NOW).refused, undefined)
  assert.equal(editByUser(no, { fields: { components: ['10'] }, version: 1 }, NOW).refused, undefined)
  const two = filedRefused(v1, 'tracker', 'Two fields', NOW, ['components', 'customfield_1'])
  const one = editByUser(two, { fields: { components: ['10'] }, version: 1 }, NOW)
  assert.deepEqual(shown(one), ['refused', ['customfield_1']], 'the other one still needs you')
  assert.deepEqual(shown(editByUser(one, { fields: { custom: { customfield_1: 'x' } }, version: 1 }, NOW)), ['ready', undefined])
  const maybe = editByUser(filedRefused(v1, 'unsure', 'timed out', NOW), { body: 'mine', version: 1 }, NOW)
  assert.deepEqual([maybe.state, maybe.refused?.by], ['ready', 'unsure'])
})
