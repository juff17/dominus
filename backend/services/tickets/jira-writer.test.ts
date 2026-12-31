import assert from 'node:assert/strict'
import { test } from 'node:test'

import type { FetchLike, JiraConfig } from '../../clients/jira/jira.ts'
import { fieldSpecs, issueBody, jiraWriter, missingRequired, sprintField } from './jira-writer.ts'
import type { NewTicket } from '../../clients/jira/tracker.ts'
import { ACCOUNT_EMAIL, SITE_URL, ticketUrl } from '../../../tests/fixtures/names.ts'

const quiet = { debug: () => {}, info: () => {}, warn: () => {}, error: () => {} }
const CONFIG: JiraConfig = { site: SITE_URL, email: ACCOUNT_EMAIL, token: 't', kind: 'classic', cloudId: '', boardId: '3', teamId: '', fieldDefaults: [] }

type Call = { url: string; method: string; body: string }

function jira(routes: Record<string, { status?: number; json?: unknown }>) {
  const calls: Call[] = []
  const fetch: FetchLike = async (url, init) => {
    const method = init.method ?? 'GET'
    calls.push({ url, method, body: typeof init.body === 'string' ? init.body : init.body ? `<${init.body.length} bytes>` : '' })
    const key = Object.keys(routes).find(k => `${method} ${url}`.includes(k))
    const r = key ? routes[key] : { status: 404 }
    const status = r.status ?? 200
    return { ok: status < 300, status, headers: { get: () => null }, text: async () => (r.json === undefined ? '' : JSON.stringify(r.json)) }
  }
  return { fetch, calls }
}

const META = {
  'GET https://acme.atlassian.net/rest/agile/1.0/board/3?': { json: {} },
  'board/3/sprint?': { json: { values: [{ id: 7, name: 'AB Sprint 2', state: 'active' }, { id: 8, name: 'AB Sprint 3', state: 'future' }, { id: 6, name: 'old', state: 'closed' }] } },
  'GET https://acme.atlassian.net/rest/agile/1.0/board/3': { json: { location: { projectKey: 'AB' } } },
  'createmeta/AB/issuetypes?': { json: { issueTypes: [{ id: '10012', name: 'Story' }, { id: '10015', name: 'Subtask', subtask: true }] } },
  'createmeta/AB/issuetypes/10012': {
    json: {
      fields: [
        { fieldId: 'summary', name: 'Summary', required: true },
        { fieldId: 'priority', name: 'Priority', required: false, schema: { type: 'priority' }, allowedValues: [{ id: '3', name: 'Medium' }] },
        { fieldId: 'components', name: 'Components', required: true, schema: { type: 'array' }, allowedValues: [{ id: '10', name: 'desktop' }] },
        { fieldId: 'customfield_1', name: 'Team', required: true, hasDefaultValue: true, schema: { type: 'team' } },
        { fieldId: 'customfield_2', name: 'Area', required: true, allowedValues: [{ id: 'a', value: 'UI' }] },
        { fieldId: 'duedate', name: 'Due date', required: false },
      ],
    },
  },
}

const TICKET: NewTicket = { project: 'AB', type: '10012', title: '[dominus] Gates show their wait', body: '## User Story\n\nAs a user, **I** want it\n\n![](/img/a.png)', priority: '3', components: ['10'], sprint: '7', images: ['/img/a.png', '/img/b.png'] }

test('fields come from the board’s project: shown and required ones, without subtasks or defaults', async () => {
  const { fetch } = jira(META)
  const r = await jiraWriter({ config: CONFIG, fetch, base: async () => SITE_URL, log: quiet }).fields()
  assert.ok(r.ok)
  assert.equal(r.value.project, 'AB')
  assert.deepEqual(r.value.sprints, [
    { id: '7', name: 'AB Sprint 2', state: 'active' },
    { id: '8', name: 'AB Sprint 3', state: 'future' },
  ])
  assert.deepEqual(r.value.types.map(t => [t.name, t.fields.map(f => `${f.id}${f.required ? '*' : ''}`)]), [['Story', ['priority', 'components*', 'customfield_1', 'customfield_2*']]])
  assert.deepEqual(r.value.types[0].fields.map(f => f.kind ?? ''), ['', '', 'team', 'choice'])
  assert.deepEqual(fieldSpecs([{ fieldId: 'customfield_2', name: 'Area', required: true, allowedValues: [{ id: 'a', value: 'UI' }] }])[0].options, [{ id: 'a', name: 'UI' }])
})

test('a required field the draft lacks is named before anything is sent', () => {
  const type = { id: '10012', name: 'Story', fields: [{ id: 'components', name: 'Components', required: true, multi: true, options: [] }, { id: 'customfield_2', name: 'Area', required: true, multi: false, options: [] }] }
  assert.deepEqual(missingRequired({ ...TICKET, components: [] }, type), ['Components', 'Area'])
})

test('the issue body is Jira wiki, with the image named by its attachment', () => {
  const b = issueBody(TICKET, new Map([['/img/a.png', 'a.png'], ['/img/b.png', 'b.png']])) as { fields: Record<string, unknown> }
  assert.deepEqual(b.fields.project, { key: 'AB' })
  assert.deepEqual(b.fields.components, [{ id: '10' }])
  assert.equal(b.fields.description, 'h2. User Story\n\nAs a user, *I* want it\n\n!a.png|thumbnail!\n\n!b.png|thumbnail!')
})

test('filing makes the ticket, adds it to the sprint and attaches each image', async () => {
  const { fetch, calls } = jira({ 'POST https://acme.atlassian.net/rest/api/2/issue': { status: 201, json: { id: '1', key: 'AB-71' } }, 'sprint/7/issue': { status: 204 }, '/attachments': { json: [] } })
  const r = await jiraWriter({ config: CONFIG, fetch, base: async () => SITE_URL, log: quiet, read: () => new Uint8Array([1, 2]) }).file(TICKET)
  assert.ok(r.ok)
  assert.deepEqual(r.value, { key: 'AB-71', url: ticketUrl('AB-71'), attached: 2, warnings: [] })
  assert.deepEqual(
    calls.map(c => `${c.method} ${c.url.replace(SITE_URL, '')}`),
    ['POST /rest/api/2/issue', 'POST /rest/agile/1.0/sprint/7/issue', 'POST /rest/api/2/issue/AB-71/attachments', 'POST /rest/api/2/issue/AB-71/attachments'],
  )
  assert.deepEqual(JSON.parse(calls[1].body), { issues: ['AB-71'] })
})

const SPRINT_FIELD = { fieldId: 'customfield_10020', name: 'Sprint', required: true, schema: { type: 'array', items: 'json', custom: 'com.pyxis.greenhopper.jira:gh-sprint' } }

test('a required Sprint is filled by the draft’s sprint, not listed as a field Dominus can’t set', () => {
  const sprint = sprintField([{ fieldId: 'summary' }, SPRINT_FIELD])
  assert.deepEqual(sprint, { id: 'customfield_10020', required: true })
  assert.deepEqual(fieldSpecs([SPRINT_FIELD]), [])
  assert.equal(sprintField([{ fieldId: 'summary' }]), undefined)
  const type = { id: '10013', name: 'Bug', fields: [], sprint }
  assert.deepEqual(missingRequired(TICKET, type), [])
  assert.deepEqual(missingRequired({ ...TICKET, sprint: undefined }, type), ['Sprint'])
})

test('a type with Sprint on its create screen gets it in the create call, as a number', async () => {
  const { fetch, calls } = jira({ 'POST https://acme.atlassian.net/rest/api/2/issue': { status: 201, json: { key: 'AB-73' } } })
  const r = await jiraWriter({ config: CONFIG, fetch, base: async () => SITE_URL, log: quiet, read: () => new Uint8Array() }).file({ ...TICKET, images: [], sprintField: 'customfield_10020' })
  assert.ok(r.ok)
  assert.deepEqual(r.value.warnings, [])
  assert.equal(calls.length, 1)
  assert.equal(JSON.parse(calls[0].body).fields.customfield_10020, 7)
})

test('a ticket made but not added to the sprint is still filed, with a warning', async () => {
  const { fetch } = jira({ 'POST https://acme.atlassian.net/rest/api/2/issue': { status: 201, json: { key: 'AB-72' } }, 'sprint/7/issue': { status: 400, json: { errorMessages: ['Sprint is closed'] } } })
  const r = await jiraWriter({ config: CONFIG, fetch, base: async () => SITE_URL, log: quiet, read: () => new Uint8Array() }).file({ ...TICKET, images: [] })
  assert.ok(r.ok)
  assert.equal(r.value.key, 'AB-72')
  assert.match(r.value.warnings[0], /not added to the sprint: .*Sprint is closed/)
  assert.equal(r.value.isOffSprint, true)
})

test('a sprint Jira refuses the token for names the scope it needs', async () => {
  const { fetch } = jira({ 'POST https://acme.atlassian.net/rest/api/2/issue': { status: 201, json: { key: 'AB-72' } }, 'sprint/7/issue': { status: 403 } })
  const r = await jiraWriter({ config: CONFIG, fetch, base: async () => SITE_URL, log: quiet, read: () => new Uint8Array() }).file({ ...TICKET, images: [] })
  assert.ok(r.ok)
  assert.match(r.value.warnings[0], /^not added to the sprint: Jira refused \(HTTP 403 .*write:sprint:jira-software/)
  assert.equal(r.value.isOffSprint, true)
})

test('sprints that couldn’t be read are asked for again, never kept as none; a board without sprints has none', async () => {
  const sprints: { status?: number; json?: unknown } = { status: 503 }
  const { fetch } = jira({ ...META, 'board/3/sprint?': sprints })
  const writer = jiraWriter({ config: CONFIG, fetch, base: async () => SITE_URL, log: quiet })
  assert.equal((await writer.fields()).ok, false)
  Object.assign(sprints, { status: 200, ...META['board/3/sprint?'] })
  const read = await writer.fields()
  assert.deepEqual(read.ok && read.value.sprints.map(s => s.id), ['7', '8'])
  sprints.status = 400
  const none = await writer.fields(true)
  assert.deepEqual(none.ok && none.value.sprints, [])
})

test('a refusal says what Jira said, and nothing else is tried', async () => {
  const { fetch, calls } = jira({ 'POST https://acme.atlassian.net/rest/api/2/issue': { status: 400, json: { errorMessages: [], errors: { components: 'Component is required.' } } } })
  const r = await jiraWriter({ config: CONFIG, fetch, base: async () => SITE_URL, log: quiet, read: () => new Uint8Array() }).file(TICKET)
  assert.ok(!r.ok)
  assert.match(r.err, /Component is required/)
  assert.equal(calls.length, 1)
})

test('an image that can’t be read stops the filing before Jira is called', async () => {
  const { fetch, calls } = jira({})
  const r = await jiraWriter({
    config: CONFIG,
    fetch,
    base: async () => SITE_URL,
    log: quiet,
    read: () => {
      throw new Error('No such screenshot: /img/a.png')
    },
  }).file(TICKET)
  assert.ok(!r.ok)
  assert.match(r.err, /No such screenshot/)
  assert.equal(calls.length, 0)
})

const PERSON = { ...TICKET, images: [], sprint: undefined, people: [{ id: 'customfield_5', name: 'Reviewer', who: 'ana@acme.test', multi: false }] }
const MADE = { 'POST https://acme.atlassian.net/rest/api/2/issue': { status: 201, json: { key: 'AB-74' } } }
const ana = { accountId: 'a1', displayName: 'Ana', emailAddress: 'ana@acme.test' }
const file = (fetch: FetchLike, t: NewTicket) => jiraWriter({ config: CONFIG, fetch, base: async () => SITE_URL, log: quiet, read: () => new Uint8Array() }).file(t)

test('a person is found in Jira by email or name before the ticket is made', async () => {
  const { fetch, calls } = jira({ 'GET https://acme.atlassian.net/rest/api/3/user/search?': { json: [ana, { accountId: 'a2', displayName: 'Ana Two' }] }, ...MADE })
  assert.ok((await file(fetch, PERSON)).ok)
  assert.deepEqual(JSON.parse(calls[1].body).fields.customfield_5, { accountId: 'a1' })
})

test('a person Jira can’t tell apart stops the filing and names the field', async () => {
  const { fetch, calls } = jira({ 'GET https://acme.atlassian.net/rest/api/3/user/search?': { json: [{ accountId: 'a2', displayName: 'Ana Two' }, { accountId: 'a3', displayName: 'Ana Three' }] }, ...MADE })
  const r = await file(fetch, { ...PERSON, people: [{ ...PERSON.people[0], who: 'Ana' }] })
  assert.deepEqual([r.ok, !r.ok && r.err, !r.ok && r.fields, calls.length], [false, 'Reviewer: 2 people match Ana: use their email', ['customfield_5'], 1])
})

test('a refusal carries the ids of the fields Jira names', async () => {
  const { fetch } = jira({ 'POST https://acme.atlassian.net/rest/api/2/issue': { status: 400, json: { errorMessages: [], errors: { customfield_9: 'Specify a valid value' } } } })
  const r = await file(fetch, { ...TICKET, images: [] })
  assert.deepEqual(!r.ok && r.fields, ['customfield_9'])
})

test('a ticket Jira was asked for and never confirmed is unsure; one it refused or never heard of is not', async () => {
  const dropped = (e: Error): FetchLike => async () => {
    throw e
  }
  const answered = (status: number) => jira({ 'POST https://acme.atlassian.net/rest/api/2/issue': { status } }).fetch
  const late = dropped(Object.assign(new Error('late'), { name: 'TimeoutError' }))
  const offline = dropped(new TypeError('fetch failed', { cause: Object.assign(new Error('refused'), { code: 'ECONNREFUSED' }) }))
  const plain = { ...TICKET, images: [] }
  const tries: [FetchLike, NewTicket][] = [[late, plain], [answered(504), plain], [answered(201), plain], [offline, plain], [answered(400), plain], [late, PERSON]]
  const all = await Promise.all(tries.map(([fetch, t]) => file(fetch, t)))
  assert.deepEqual(all.map(r => !r.ok && !!r.isUnsure), [true, true, true, false, false, false])
})

test('every page of a type’s fields is read', async () => {
  const many = Array.from({ length: 100 }, (_, i) => ({ fieldId: `customfield_${i + 100}`, name: `F${i}`, required: false, schema: { type: 'string' } }))
  const last = { fieldId: 'customfield_9', name: 'Potato', required: true, schema: { type: 'string' } }
  const { fetch } = jira({ 'issuetypes/10012?maxResults=100&startAt=100': { json: { total: 101, fields: [last] } }, ...META, 'createmeta/AB/issuetypes/10012': { json: { total: 101, fields: many } } })
  const r = await jiraWriter({ config: CONFIG, fetch, base: async () => SITE_URL, log: quiet }).fields()
  assert.ok(r.ok)
  const fields = r.value.types[0].fields
  assert.equal(fields.length, 101)
  assert.deepEqual([fields[0].isExtra, fields.at(-1)], [true, { id: 'customfield_9', name: 'Potato', required: true, multi: false, options: [], kind: 'text' }])
})
