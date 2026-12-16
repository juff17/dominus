import assert from 'node:assert/strict'
import { test } from 'node:test'

import { readTeams, teamDefaults } from './jira-teams.ts'
import { fieldKind } from './field-values.ts'
import { optionFor } from './options.ts'
import type { FieldSpec, IssueType } from './tracker.ts'

const quiet = { debug: () => {} }
const FIELD = 'customfield_10001'
const A = '36885b3c-1bf0-4f85-a357-c5b858c31de4'
const B = '46885b3c-1bf0-4f85-a357-c5b858c31de4'
const C = '56885b3c-1bf0-4f85-a357-c5b858c31de4'
const issue = (id: string, name: string) => ({ key: 'TB-1', fields: { [FIELD]: { id, name } } })

function site(answers: unknown[]) {
  const asked: URLSearchParams[] = []
  const get = async (path: string) => {
    asked.push(new URL(path, 'https://x').searchParams)
    return answers[asked.length - 1] ?? { issues: [], isLast: true }
  }
  return { get, asked }
}

test('teams come from the project’s tickets by name, each search leaving out the ones found', async () => {
  const { get, asked } = site([{ issues: [issue(B, 'Payments'), issue(B, 'Payments')], isLast: false }, { issues: [issue(A, 'Growth')], isLast: true }])
  assert.deepEqual(await readTeams({ get, project: 'TB', field: FIELD, chosen: A, log: quiet }), [{ id: A, name: 'Growth' }, { id: B, name: 'Payments' }])
  assert.deepEqual(
    asked.map(q => q.get('jql')),
    ['project = "TB" AND "Team[Team]" is not EMPTY ORDER BY updated DESC', `project = "TB" AND "Team[Team]" is not EMPTY AND "Team[Team]" not in (${B}) ORDER BY updated DESC`],
  )
  assert.equal(asked[0].get('fields'), FIELD)
})

test('the team in Settings gets its name even when no ticket in the project has it', async () => {
  const { get, asked } = site([{ issues: [], isLast: true }, { issues: [issue(C, 'Platform')], isLast: true }])
  assert.deepEqual(await readTeams({ get, project: 'TB', field: FIELD, chosen: C, log: quiet }), [{ id: C, name: 'Platform' }])
  assert.equal(asked[1].get('jql'), `"Team[Team]" = ${C}`)
})

test('a custom field is Jira’s Team, the project’s own team field, or another choice', () => {
  assert.equal(fieldKind(FIELD, 'Team', { type: 'team' }, 0), 'team')
  assert.equal(fieldKind(FIELD, 'Team', { type: 'any', custom: 'com.atlassian.teams:rm-teams-custom-field-team' }, 0), 'team')
  assert.equal(fieldKind('customfield_2', 'Sprint Team', { type: 'option' }, 3), 'ownTeam')
  assert.equal(fieldKind('customfield_2', 'Steam pressure', { type: 'option' }, 3), 'choice')
  assert.equal(fieldKind('customfield_2', 'Sprint Team', { type: 'string' }, 0), 'text')
  assert.equal(fieldKind('priority', 'Priority', { type: 'priority' }, 5), undefined)
})

test('defaults are keyed by field, and a Sprint Team value Jira no longer has is dropped', () => {
  const types: IssueType[] = [
    {
      id: '1',
      name: 'Story',
      fields: [
        { id: FIELD, name: 'Team', required: false, multi: false, options: [], kind: 'team' },
        { id: 'customfield_2', name: 'Sprint Team', required: true, multi: false, options: [{ id: '7', name: 'Payments' }], kind: 'ownTeam' },
      ],
    },
  ]
  assert.deepEqual(teamDefaults(types, A, 'customfield_2=7'), { [FIELD]: A, customfield_2: '7' })
  assert.deepEqual(teamDefaults(types, '', 'customfield_2=8'), {})
  assert.deepEqual(teamDefaults([], A, 'customfield_2=7'), {})
})

test('a value saved from one issue type becomes the option of the same name on another', () => {
  const own = (options: FieldSpec['options']): FieldSpec => ({ id: 'customfield_2', name: 'Sprint Team', required: true, multi: false, options, kind: 'ownTeam' })
  const story = own([{ id: '7', name: 'Payments' }, { id: '8', name: 'Growth' }])
  const bug = own([{ id: '17', name: 'Payments' }])
  const types: IssueType[] = [{ id: '1', name: 'Story', fields: [story] }, { id: '2', name: 'Bug', fields: [bug] }]
  assert.equal(optionFor(types, story, '7'), '7')
  assert.equal(optionFor(types, bug, '7'), '17')
  assert.equal(optionFor(types, bug, '8'), '')
  assert.equal(optionFor(types, bug, ''), '')
  assert.equal(optionFor(types, { ...bug, kind: 'team', options: [] }, A), A)
})
