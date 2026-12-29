import assert from 'node:assert/strict'
import { test } from 'node:test'
import { shownFields } from './shown-fields.ts'

type Field = [id: string, name: string, schema: Record<string, unknown>, value: unknown]

const PICKER = 'com.atlassian.jira.plugin.system.customfieldtypes'
const custom = (type: string, items?: string, key = `${PICKER}:any`) => ({ type, ...(items ? { items } : {}), custom: key })

const issueOf = (...fields: Field[]) => ({
  names: Object.fromEntries(fields.map(([id, name]) => [id, name])),
  schema: Object.fromEntries(fields.map(([id, , schema]) => [id, schema])),
  fields: Object.fromEntries(fields.map(([id, , , value]) => [id, value])),
})

const shown = (issue: unknown) => shownFields(issue).map(f => [f.name, f.kind, f.value])

test('any custom field with a value shows under its name in Jira, whatever its type', () => {
  const doc = { type: 'doc', content: [{ type: 'paragraph', content: [{ type: 'text', text: 'One partner first.' }] }] }
  const issue = issueOf(
    ['customfield_1', 'Software engineer', custom('user'), { displayName: 'Sam' }],
    ['customfield_2', 'Reviewers', custom('array', 'user'), [{ displayName: 'Sam' }, { displayName: 'Kit' }]],
    ['customfield_3', 'Area', custom('option-with-child'), { value: 'Partners', child: { value: 'Exports' } }],
    ['customfield_4', 'Flagged', custom('array', 'option'), [{ value: 'Impediment' }]],
    ['customfield_13', 'Needs QA', custom('array', 'option'), [{ value: 'Needs QA' }]],
    ['customfield_5', 'Effort', custom('number'), 0],
    ['customfield_6', 'Design', custom('string'), 'https://design.example.com/a'],
    ['customfield_7', 'Rollout', custom('string'), doc],
    ['customfield_8', 'Team', custom('team'), { id: 't', name: 'Billing' }],
    ['customfield_10', 'Squad', custom('any', undefined, 'com.atlassian.teams:rm-teams-custom-field-team'), { id: 't', name: 'Core', title: 'Core', isShared: true }],
    ['customfield_11', 'Account', custom('option2'), { id: 4, value: 'Acme' }],
    ['customfield_12', 'Sprint', custom('array', 'json', 'com.pyxis.greenhopper.jira:gh-sprint'), [{ id: 8, name: 'Sprint 42' }]],
    ['customfield_9', 'Start date', custom('date'), '2027-01-15'],
    ['fixVersions', 'Fix versions', { type: 'array', items: 'version', system: 'fixVersions' }, [{ name: '1.2' }]],
  )
  assert.deepEqual(shown(issue), [
    ['Account', 'text', 'Acme'],
    ['Area', 'text', 'Partners / Exports'],
    ['Design', 'link', 'https://design.example.com/a'],
    ['Effort', 'text', '0'],
    ['Fix versions', 'text', '1.2'],
    ['Flagged', 'text', 'Impediment'],
    ['Needs QA', 'text', 'Needs QA'],
    ['Reviewers', 'person', 'Sam, Kit'],
    ['Rollout', 'long', 'One partner first.'],
    ['Software engineer', 'person', 'Sam'],
    ['Sprint', 'text', 'Sprint 42'],
    ['Squad', 'text', 'Core'],
    ['Start date', 'date', '2027-01-15'],
    ['Team', 'text', 'Billing'],
  ])
})

test('empty fields, Jira’s own plumbing and what the ticket already shows are left out', () => {
  const issue = issueOf(
    ['customfield_1', 'QA', custom('user'), null],
    ['customfield_2', 'Approvers', custom('array', 'user'), []],
    ['customfield_3', 'Rank', custom('any', undefined, 'com.pyxis.greenhopper.jira:gh-lexo-rank'), '0|i0015f:'],
    ['customfield_4', 'Issue color', custom('string', undefined, 'com.pyxis.greenhopper.jira:jsw-issue-color'), 'purple'],
    ['customfield_8', 'Epic Color', custom('string', undefined, 'com.pyxis.greenhopper.jira:gh-epic-color'), 'color_4'],
    ['customfield_9', '[CHART] Date of First Response', custom('datetime', undefined, 'com.atlassian.jira.ext.charting:firstresponsedate'), '2027-01-15T10:00:00.000+0000'],
    ['customfield_5', 'Development', custom('any'), '{}'],
    ['customfield_6', 'Time to resolution', custom('sd-servicelevelagreement', undefined, 'com.atlassian.servicedesk:sd-sla-field'), { id: '1', name: 'Time to resolution' }],
    ['summary', 'Summary', { type: 'string', system: 'summary' }, 'Add rate limits'],
    ['created', 'Created', { type: 'datetime', system: 'created' }, '2027-01-15T10:00:00.000+0000'],
  )
  assert.deepEqual(shown(issue), [])
  assert.deepEqual(shown(null), [])
})
