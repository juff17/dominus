import assert from 'node:assert/strict'
import { test } from 'node:test'

import { fieldKind, fieldValue, isCustomId, optionsOf, refusedFields } from './field-values.ts'
import type { FieldSpec } from './tracker.ts'

const field = (name: string, kind: FieldSpec['kind'], multi = false): FieldSpec => ({ id: 'customfield_9', name, required: true, multi, options: [], ...(kind ? { kind } : {}) })
const sent = (kind: FieldSpec['kind'], v: string, multi = false) => fieldValue(field('Potato', kind, multi), v)

test('a field’s kind comes from its type in Jira', () => {
  assert.equal(fieldKind('customfield_9', { type: 'option' }, 3), 'choice')
  assert.equal(fieldKind('customfield_9', { type: 'string' }, 0), 'text')
  assert.equal(fieldKind('customfield_9', { type: 'number' }, 0), 'number')
  assert.equal(fieldKind('customfield_9', { type: 'array', items: 'string' }, 0), 'words')
  assert.equal(fieldKind('customfield_9', { type: 'array', items: 'user' }, 0), 'person')
  assert.equal(fieldKind('customfield_9', { type: 'any' }, 0), undefined)
  assert.equal(fieldKind('customfield_9', { type: 'team' }, 0), 'team')
  assert.equal(fieldKind('customfield_9', { type: 'any', custom: 'com.atlassian.teams:rm-teams-custom-field-team' }, 0), 'team')
  assert.equal(fieldKind('priority', { type: 'priority' }, 5), undefined)
  assert.equal(fieldKind('versions', { type: 'array', items: 'version' }, 2), 'choice')
  assert.equal(fieldKind('duedate', { type: 'date' }, 0), 'date')
  assert.equal(fieldKind('assignee', { type: 'user' }, 0), 'person')
  assert.equal(fieldKind('parent', { type: 'issuelink' }, 0), 'issue')
})

test('each kind is sent in the shape Jira takes', () => {
  assert.deepEqual(sent('choice', '7'), { value: { id: '7' } })
  assert.deepEqual(sent('choice', '7', true), { value: [{ id: '7' }] })
  assert.deepEqual(sent('choice', '7/71'), { value: { id: '7', child: { id: '71' } } })
  assert.deepEqual(sent('text', 'none'), { value: 'none' })
  assert.deepEqual(sent('number', '0'), { value: 0 })
  assert.deepEqual(sent('date', '2027-01-15'), { value: '2027-01-15' })
  assert.deepEqual(sent('datetime', '2027-01-15T09:30Z'), { value: '2027-01-15T09:30:00.000+0000' })
  assert.deepEqual(sent('words', 'a  b, c'), { value: ['a', 'b', 'c'] })
  assert.deepEqual(sent('issue', 'tb-7'), { value: { key: 'TB-7' } })
  assert.deepEqual(sent('number', 'many'), { err: 'Potato must be a number' })
  assert.match(JSON.stringify(sent('date', 'soon')), /Potato must be a date/)
  assert.match(JSON.stringify(sent('datetime', 'soon')), /Potato must be a date and time/)
})

test('a cascading list offers each parent and its children', () => {
  assert.deepEqual(optionsOf([{ id: '7', value: 'EU', children: [{ id: '71', value: 'Spain' }] }, { id: '8', value: 'US' }]), [
    { id: '7', name: 'EU' },
    { id: '7/71', name: 'EU / Spain' },
    { id: '8', name: 'US' },
  ])
})

test('a refusal points at the fields Jira names, by id or in its words', () => {
  const a = { ...field('Potato', 'text'), id: 'customfield_1' }
  const b = { ...field('Squad', 'choice'), id: 'customfield_2' }
  assert.deepEqual(refusedFields([a, b], 'HTTP 400: Specify a valid value', ['customfield_2']), [b])
  assert.deepEqual(refusedFields([a, b], 'A potato must be selected', []), [a])
  assert.deepEqual(refusedFields([a, b], 'HTTP 500', []), [])
})

test('a draft can’t set the fields Dominus sends itself', () => {
  assert.deepEqual(['customfield_1', 'versions', 'parent', 'summary', 'project', 'priority', '__proto__'].map(isCustomId), [true, true, true, false, false, false, false])
})
