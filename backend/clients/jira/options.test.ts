import assert from 'node:assert/strict'
import { test } from 'node:test'

import { fieldDefaults, optionFor } from './options.ts'
import type { FieldSpec, IssueType } from './tracker.ts'

const TEAM = '36885b3c-1bf0-4f85-a357-c5b858c31de4'
const list = (id: string, options: FieldSpec['options']): FieldSpec => ({ id, name: 'Potato', required: true, multi: false, options, kind: 'choice' })
const team: FieldSpec = { id: 'customfield_1', name: 'Team', required: false, multi: false, options: [], kind: 'team' }
const story = list('customfield_2', [{ id: '7', name: 'Spuds' }, { id: '8', name: 'Chips' }])
const bug = list('customfield_2', [{ id: '17', name: 'Spuds' }])
const severity = list('customfield_3', [{ id: '9', name: 'High' }])
const types: IssueType[] = [{ id: '1', name: 'Story', fields: [team, story] }, { id: '2', name: 'Bug', fields: [bug, severity] }]

test('a value saved from one issue type becomes the option of the same name on another', () => {
  assert.equal(optionFor(types, story, '7'), '7')
  assert.equal(optionFor(types, bug, '7'), '17')
  assert.equal(optionFor(types, bug, '8'), '')
  assert.equal(optionFor(types, bug, ''), '')
  assert.equal(optionFor(types, team, TEAM), TEAM)
})

test('every list field can have a default, and a value Jira no longer has is dropped', () => {
  assert.deepEqual(fieldDefaults(types, TEAM, ['customfield_2=7', 'customfield_3=9']), { customfield_1: TEAM, customfield_2: '7', customfield_3: '9' })
  assert.deepEqual(fieldDefaults(types, '', ['customfield_2=99', 'customfield_4=1']), {})
  assert.deepEqual(fieldDefaults([], TEAM, ['customfield_2=7']), {})
})
