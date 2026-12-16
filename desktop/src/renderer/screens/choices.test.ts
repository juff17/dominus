import assert from 'node:assert/strict'
import { test } from 'node:test'

import { draftOptions, ownTeamField, ownTeamNote, ownTeamValues, settingOptions, splitFields, teamsNote } from './choices.ts'
import type { FieldSpec, TicketFields } from './draft-model.ts'

const TEAM: FieldSpec = { id: 'customfield_1', name: 'Team', required: false, multi: false, options: [], kind: 'team' }
const OWN: FieldSpec = { id: 'customfield_2', name: 'Sprint Team', required: true, multi: false, options: [{ id: '7', name: 'Payments' }, { id: '8', name: 'Growth' }], kind: 'ownTeam' }
const FIELDS: TicketFields = { project: 'TB', types: [{ id: '1', name: 'Story', fields: [TEAM, OWN] }], sprints: [], teams: [{ id: 'a', name: 'Alpha' }], defaults: {} }
const labels = (list: { label: string }[]) => list.map(o => o.label)

test('a draft’s dropdown shows names, and says when the value comes from Settings', () => {
  assert.deepEqual(labels(draftOptions(FIELDS, TEAM, '')), ['None', 'Alpha'])
  assert.deepEqual(labels(draftOptions(FIELDS, OWN, '')), ['Pick one…', 'Payments', 'Growth'])
  assert.deepEqual(labels(draftOptions({ ...FIELDS, defaults: { customfield_1: 'a', customfield_2: '8' } }, TEAM, '')), ['Alpha (from Settings)', 'None', 'Alpha'])
  assert.deepEqual(labels(draftOptions({ ...FIELDS, defaults: { customfield_2: '8' } }, OWN, '')), ['Growth (from Settings)', 'Payments', 'Growth'])
  assert.deepEqual(labels(draftOptions(FIELDS, TEAM, '36885b3c-1bf0')), ['None', 'Alpha', 'Unknown value (36885b3c)'])
})

test('Settings keeps the saved value in the list while Jira is read, and if Jira no longer has it', () => {
  assert.deepEqual(settingOptions(null, true, 'Every team', 'a'), [{ value: 'a', label: 'Reading from Jira…' }])
  assert.deepEqual(settingOptions(FIELDS.teams, false, 'Every team', 'a'), [{ value: '', label: 'Every team' }, { value: 'a', label: 'Alpha' }])
  assert.deepEqual(labels(settingOptions([], false, 'Every team', 'gone')), ['Every team', 'Unknown value (gone)'])
  assert.deepEqual(ownTeamValues(ownTeamField(FIELDS)), [{ id: 'customfield_2=7', name: 'Payments' }, { id: 'customfield_2=8', name: 'Growth' }])
})

test('an empty list says why', () => {
  const bare = { ...FIELDS, types: [], teams: [] }
  assert.equal(teamsNote(FIELDS, ''), '')
  assert.match(teamsNote({ ...FIELDS, teams: [] }, ''), /No ticket in this project has a team yet/)
  assert.match(teamsNote(bare, ''), /no Team field/)
  assert.equal(teamsNote({ ...FIELDS, teamsErr: 'HTTP 400' }, ''), "Can't list the teams: HTTP 400")
  assert.equal(ownTeamNote(FIELDS, ''), 'Fills Sprint Team, which Jira requires.')
  assert.match(ownTeamNote(bare, ''), /no team field of its own/)
})

test('a default saved from Story shows as the Bug option of the same name', () => {
  const bug: FieldSpec = { ...OWN, options: [{ id: '17', name: 'Payments' }] }
  const fields = { ...FIELDS, types: [...FIELDS.types, { id: '2', name: 'Bug', fields: [bug] }] }
  assert.deepEqual(labels(draftOptions({ ...fields, defaults: { customfield_2: '7' } }, bug, '')), ['Payments (from Settings)', 'Payments'])
  assert.deepEqual(labels(draftOptions({ ...fields, defaults: { customfield_2: '8' } }, bug, '')), ['Pick one…', 'Payments'])
})

test('an optional field stays under More fields until it has a value or Jira names it', () => {
  const extra = (id: string): FieldSpec => ({ id, name: id, required: false, multi: false, options: [], kind: 'text', isExtra: true })
  const all = [OWN, extra('a'), extra('b'), extra('c')]
  const { main, extra: rest } = splitFields(all, { fields: { custom: { a: 'x' } }, refused: { at: 0, err: '', fields: ['b'] } })
  assert.deepEqual([main.map(f => f.id), rest.map(f => f.id)], [['customfield_2', 'a', 'b'], ['c']])
})
