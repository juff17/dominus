import assert from 'node:assert/strict'
import { test } from 'node:test'

import { type FetchLike, type JiraConfig, DESCRIPTION_MAX, columnPhase, jiraClient, parseMeta, sprintJql } from './jira.ts'
import { pickSprint } from './sprints.ts'
import { adfText } from './adf-text.ts'
import { factLines, handoffFacts, scoutText, startedColumn } from './tracker.ts'
import { ACCOUNT_EMAIL, SITE_URL, ticketUrl } from '../../../tests/fixtures/names.ts'

const quiet = { debug: () => {}, info: () => {}, warn: () => {} }

const CONFIG: JiraConfig = { site: 'https://acme.atlassian.net/', email: ACCOUNT_EMAIL, token: 'secret-token', kind: 'scoped', cloudId: '', boardId: '42', teamId: '', fieldDefaults: [] }

const BOARD_CONFIG = {
  name: 'Payments',
  columnConfig: {
    columns: [
      { name: 'To Do', statuses: [{ id: '1' }] },
      { name: 'In Progress', statuses: [{ id: '3' }] },
      { name: 'In Review', statuses: [{ id: '4' }] },
      { name: 'Done', statuses: [{ id: '5' }] },
    ],
  },
  estimation: { field: { fieldId: 'customfield_10016' } },
}
const STATUSES = [
  { id: '1', statusCategory: { key: 'new' } },
  { id: '3', statusCategory: { key: 'indeterminate' } },
  { id: '4', statusCategory: { key: 'indeterminate' } },
  { id: '5', statusCategory: { key: 'done' } },
  { id: '9', statusCategory: { key: 'new' } },
]
const SPRINTS = {
  values: [
    { id: 7, name: 'Sprint 41b', state: 'active', startDate: '2026-11-10T00:00:00Z' },
    { id: 8, name: 'Sprint 42', state: 'active', startDate: '2026-11-18T00:00:00Z', endDate: '2026-12-02T00:00:00Z' },
    { id: 9, name: 'Sprint 43', state: 'future', startDate: '2026-12-03T00:00:00Z' },
  ],
}
const issue = (key: string, status: string, assignee?: string, extra: Record<string, unknown> = {}) => ({
  id: String(10000 + Number(key.split('-')[1])),
  key,
  fields: {
    summary: `${key} summary`,
    status: { id: status },
    issuetype: { name: 'Story', iconUrl: `${SITE_URL}/images/icons/issuetypes/story.svg` },
    priority: { name: 'High', iconUrl: 'https://elsewhere.example.com/images/icons/high.svg' },
    updated: '2026-11-22T10:00:00Z',
    assignee: assignee ? { accountId: assignee, displayName: assignee === 'me-1' ? 'Me' : 'Other' } : null,
    customfield_10016: 3,
    ...extra,
  },
})
const ISSUES = [issue('ENG-1', '1'), issue('ENG-2', '3', 'me-1', { parent: { key: 'ENG-90', fields: { summary: 'Payouts v2' } } }), issue('ENG-3', '9'), issue('ENG-4', '4', 'someone-else')]

type Call = { url: string; auth: boolean; method?: string; body?: string }
function fakeFetch(answers: Record<string, unknown>, opts: { status?: Record<string, number>; headers?: Record<string, string> } = {}) {
  const calls: Call[] = []
  const fetch: FetchLike = async (url, init) => {
    calls.push({ url, auth: 'Authorization' in init.headers, method: init.method, body: typeof init.body === 'string' ? init.body : undefined })
    const match = Object.keys(answers).find(k => url.includes(k)) ?? Object.keys(opts.status ?? {}).find(k => url.includes(k))
    const status: number = (match ? opts.status?.[match] : undefined) ?? (match ? 200 : 404)
    return {
      ok: status < 300,
      status,
      headers: { get: (n: string) => opts.headers?.[n] ?? null },
      text: async () => (match && match in answers ? JSON.stringify(answers[match]) : ''),
    }
  }
  return { fetch, calls }
}

const ANSWERS = {
  '_edge/tenant_info': { cloudId: 'cloud-1' },
  '/rest/api/3/myself': { accountId: 'me-1', displayName: 'Me' },
  '/configuration': BOARD_CONFIG,
  '/rest/api/3/status': STATUSES,
  '/sprint?state=': SPRINTS,
  '/rest/software/1.0/board/42/sprint/8/issue': { issues: ISSUES, nextPageToken: null, isLast: true },
}

test('a scoped token goes through the gateway, with the cloud id tenant_info gives, unauthenticated only there', async () => {
  const { fetch, calls } = fakeFetch(ANSWERS)
  let saved = ''
  const jira = jiraClient({ config: CONFIG, fetch, log: quiet, onCloudId: id => (saved = id) })
  const r = await jira.board()
  assert.ok(r.ok)
  assert.equal(saved, 'cloud-1')
  assert.equal(calls[0].url, 'https://acme.atlassian.net/_edge/tenant_info')
  assert.equal(calls[0].auth, false)
  assert.ok(calls.slice(1).every(c => c.url.startsWith('https://api.atlassian.com/ex/jira/cloud-1/') && c.auth))
})

test('an estimate too large for a number is left out, not shown as Infinity', async () => {
  const { fetch } = fakeFetch(ANSWERS)
  const huge: FetchLike = async (url, init) => {
    const res = await fetch(url, init)
    return { ...res, text: async () => (await res.text()).replaceAll('"customfield_10016":3', '"customfield_10016":1e999') }
  }
  const r = await jiraClient({ config: CONFIG, fetch: huge, log: quiet }).board()
  assert.ok(r.ok)
  assert.equal(r.value.mine.length, 1)
  assert.equal(r.value.mine[0].points, undefined)
})

test('a classic token reads the site itself', async () => {
  const { fetch, calls } = fakeFetch(ANSWERS)
  const r = await jiraClient({ config: { ...CONFIG, kind: 'classic' }, fetch, log: quiet }).board()
  assert.ok(r.ok)
  assert.ok(calls.every(c => c.url.startsWith('https://acme.atlassian.net/rest/')))
})

test('the board copies the columns, picks the newest active sprint and splits unassigned from mine', async () => {
  const { fetch } = fakeFetch(ANSWERS)
  const r = await jiraClient({ config: CONFIG, fetch, log: quiet }).board()
  assert.ok(r.ok)
  const b = r.value
  assert.deepEqual(
    b.columns.map(c => [c.name, c.phase]),
    [
      ['To Do', 'todo'],
      ['In Progress', 'doing'],
      ['In Review', 'doing'],
      ['Done', 'done'],
    ],
  )
  assert.equal(b.sprint?.name, 'Sprint 42')
  assert.deepEqual(b.others, ['Sprint 41b'])
  assert.equal(b.next?.name, 'Sprint 43')
  assert.deepEqual(
    b.unassigned.map(t => t.key),
    ['ENG-1'],
  )
  assert.deepEqual(
    b.mine.map(t => t.key),
    ['ENG-2'],
  )
  const mine = b.mine[0]
  assert.equal(mine.url, ticketUrl('ENG-2'))
  assert.equal(mine.points, 3)
  assert.equal(mine.parent, 'Payouts v2')
  assert.equal(b.unassigned[0]?.parent, undefined)
  assert.equal(mine.type, 'story')
  assert.equal(mine.typeIcon, '/images/icons/issuetypes/story.svg')
  assert.equal(mine.priorityIcon, undefined)
  assert.equal(mine.column, 's3')
})

test('the issue call asks only for unassigned or mine, with the team when one is set', async () => {
  const { fetch, calls } = fakeFetch(ANSWERS)
  await jiraClient({ config: { ...CONFIG, teamId: 'team-uuid' }, fetch, log: quiet }).board()
  const url = new URL(calls.find(c => c.url.includes('/issue?'))?.url ?? '')
  assert.equal(url.searchParams.get('jql'), '(assignee is EMPTY OR assignee = currentUser()) AND "Team[Team]" = team-uuid')
  assert.equal(url.searchParams.get('reconcileIssues'), null)
  assert.match(url.searchParams.get('fields') ?? '', /customfield_10016/)
  assert.equal(sprintJql(''), '(assignee is EMPTY OR assignee = currentUser())')
})

test('tickets to reconcile go to Jira as the issue ids read before, and a key not read yet is left out', async () => {
  const { fetch, calls } = fakeFetch(ANSWERS)
  const jira = jiraClient({ config: CONFIG, fetch, log: quiet })
  const sent = () => new URL(calls.filter(c => c.url.includes('/issue?')).at(-1)?.url ?? '').searchParams.get('reconcileIssues')
  assert.ok((await jira.board({ reconcile: ['ENG-2'] })).ok)
  assert.equal(sent(), null)
  assert.ok((await jira.board({ reconcile: ['ENG-2', 'ENG-99', 'ENG-1'] })).ok)
  assert.equal(sent(), '10002,10001')
})

test('an answer with no list of tickets is a failure, never an empty board', async () => {
  const { fetch } = fakeFetch({ ...ANSWERS, '/rest/software/1.0/board/42/sprint/8/issue': { message: 'Bad Gateway' } })
  const r = await jiraClient({ config: CONFIG, fetch, log: quiet }).board()
  assert.ok(!r.ok)
  assert.match(r.err, /No list of tickets/)
})

test('a site without the new endpoint falls back to the agile one', async () => {
  const answers: Record<string, unknown> = { ...ANSWERS, '/rest/agile/1.0/board/42/sprint/8/issue': { issues: ISSUES, total: 4 } }
  delete answers['/rest/software/1.0/board/42/sprint/8/issue']
  const { fetch, calls } = fakeFetch(answers)
  const r = await jiraClient({ config: CONFIG, fetch, log: quiet }).board()
  assert.ok(r.ok)
  assert.equal(r.value.unassigned.length, 1)
  assert.ok(calls.some(c => c.url.includes('/rest/agile/1.0/board/42/sprint/8/issue')))
})

test('me and the board asked at once share one /myself, and a failed one is asked again', async () => {
  const { fetch, calls } = fakeFetch(ANSWERS)
  const jira = jiraClient({ config: { ...CONFIG, kind: 'classic' }, fetch, log: quiet })
  const [me, board] = await Promise.all([jira.me(), jira.board()])
  assert.ok(me.ok && board.ok)
  assert.equal(calls.filter(c => c.url.includes('/myself')).length, 1)

  const down = fakeFetch(ANSWERS, { status: { '/rest/api/3/myself': 500 } })
  const flaky = jiraClient({ config: { ...CONFIG, kind: 'classic' }, fetch: down.fetch, log: quiet })
  assert.equal((await flaky.me()).ok, false)
  assert.equal((await flaky.me()).ok, false)
  assert.equal(down.calls.filter(c => c.url.includes('/myself')).length, 2)
})

test('columns and sprint are cached, and fresh asks again', async () => {
  const { fetch, calls } = fakeFetch(ANSWERS)
  let t = 0
  const jira = jiraClient({ config: CONFIG, fetch, log: quiet, now: () => t })
  await jira.board()
  await jira.board()
  assert.equal(calls.filter(c => c.url.includes('/configuration')).length, 1)
  await jira.board({ fresh: true })
  assert.equal(calls.filter(c => c.url.includes('/configuration')).length, 2)
  t = 16 * 60 * 1000
  await jira.board()
  assert.equal(calls.filter(c => c.url.includes('/configuration')).length, 3)
})

test('a refused token, a 429 and a missing value each say why, and the token never appears', async () => {
  const refused = fakeFetch({}, { status: { '/rest/api/3/myself': 401, '/configuration': 401, '/sprint?state=': 401, '/rest/api/3/status': 401, '_edge/tenant_info': 200 } })
  const r1 = await jiraClient({ config: { ...CONFIG, kind: 'classic' }, fetch: refused.fetch, log: quiet }).board()
  assert.equal(r1.ok, false)
  assert.ok(!r1.ok && r1.why === 'auth')
  assert.ok(!JSON.stringify(r1).includes('secret-token'))

  const limited = fakeFetch({}, { status: { '/rest/api/3/myself': 429, '/configuration': 429, '/sprint?state=': 429, '/rest/api/3/status': 429 }, headers: { 'Retry-After': '12' } })
  const r2 = await jiraClient({ config: { ...CONFIG, kind: 'classic' }, fetch: limited.fetch, log: quiet }).board()
  assert.ok(!r2.ok && r2.why === 'limited' && r2.retryAfter === 12)

  const r3 = await jiraClient({ config: { ...CONFIG, token: '' }, fetch: fakeFetch(ANSWERS).fetch, log: quiet }).board()
  assert.ok(!r3.ok && r3.why === 'missing' && r3.err === 'JIRA_API_TOKEN')
  const r4 = await jiraClient({ config: { ...CONFIG, boardId: '' }, fetch: fakeFetch(ANSWERS).fetch, log: quiet }).board()
  assert.ok(!r4.ok && r4.why === 'missing' && r4.err === 'board')
})

test('the token goes only in the Authorization header, base64 with the email', async () => {
  const seen: string[] = []
  const fetch: FetchLike = async (url, init) => {
    seen.push(url, init.headers.Authorization ?? '')
    return { ok: true, status: 200, headers: { get: () => null }, text: async () => JSON.stringify({ accountId: 'me-1', displayName: 'Me' }) }
  }
  await jiraClient({ config: { ...CONFIG, kind: 'classic' }, fetch, log: quiet }).me()
  assert.equal(seen[1], `Basic ${Buffer.from('me@acme.test:secret-token').toString('base64')}`)
  assert.ok(!seen[0].includes('secret-token'))
})

test('boards are found by name, of any type', async () => {
  const { fetch, calls } = fakeFetch({
    '/rest/agile/1.0/board?': { values: [{ id: 42, name: 'Payments', location: { projectKey: 'PAY' } }] },
  })
  const r = await jiraClient({ config: { ...CONFIG, kind: 'classic', boardId: '' }, fetch, log: quiet }).boards('Payments')
  assert.ok(r.ok)
  assert.deepEqual(r.value, [{ id: '42', name: 'Payments', project: 'PAY' }])
  const url = new URL(calls[0].url)
  assert.equal(url.searchParams.get('type'), null)
  assert.equal(url.searchParams.get('name'), 'Payments')
})

test('a board without sprints reads as one with no active sprint', async () => {
  const { '/sprint?state=': _, ...rest } = ANSWERS
  const { fetch, calls } = fakeFetch(rest, { status: { '/sprint?state=': 400 } })
  const r = await jiraClient({ config: CONFIG, fetch, log: quiet }).board()
  assert.ok(r.ok)
  assert.equal(r.value.sprint, null)
  assert.deepEqual([r.value.unassigned, r.value.mine], [[], []])
  assert.ok(!calls.some(c => c.url.includes('/issue')))
})

test('a refused sprint call still fails the board', async () => {
  const { fetch } = fakeFetch(ANSWERS, { status: { '/sprint?state=': 403 } })
  const r = await jiraClient({ config: CONFIG, fetch, log: quiet }).board()
  assert.ok(!r.ok)
  assert.equal(r.why, 'auth')
})

test('a column is started only when every status in it is in progress, and the started one follows the to-do ones', () => {
  assert.deepEqual(columnPhase(['new'], 0, 4), { phase: 'todo', started: false })
  assert.deepEqual(columnPhase(['indeterminate', 'indeterminate'], 1, 4), { phase: 'doing', started: true })
  assert.deepEqual(columnPhase(['indeterminate', 'new'], 1, 4), { phase: 'doing', started: false })
  assert.deepEqual(columnPhase(['', ''], 3, 4), { phase: 'done', started: false })
  const meta = parseMeta(BOARD_CONFIG, STATUSES)
  assert.equal(startedColumn(meta.columns)?.name, 'In Progress')
  const withSelected = parseMeta(
    { columnConfig: { columns: [{ name: 'Backlog', statuses: [{ id: '1' }] }, { name: 'Selected', statuses: [{ id: '9' }] }, ...BOARD_CONFIG.columnConfig.columns.slice(1)] } },
    STATUSES,
  )
  assert.equal(startedColumn(withSelected.columns)?.name, 'In Progress')
  assert.equal(startedColumn(parseMeta(BOARD_CONFIG, []).columns), undefined)
})

test('between sprints there is no sprint, but the next planned one', () => {
  const p = pickSprint([{ id: 9, name: 'Sprint 43', state: 'future', startDate: '2026-12-03' }])
  assert.equal(p.sprint, null)
  assert.equal(p.next?.name, 'Sprint 43')
})

test('a column keeps its id when others are added, taken away or put in another order, and no two share one', () => {
  const idsOf = (columns: unknown[]) => new Map(parseMeta({ columnConfig: { columns } }, STATUSES).columns.map(c => [c.name, c.id]))
  const { columns } = BOARD_CONFIG.columnConfig
  const was = idsOf(columns)
  const [todo, doing, review, done] = columns
  for (const now of [[todo, doing, { name: 'Blocked', statuses: [{ id: '9' }] }, { name: 'Empty', statuses: [] }, { name: 'Empty too', statuses: [] }, review, done], [review, done, todo], [{ ...review, name: 'Checking' }]]) {
    const ids = idsOf(now)
    assert.equal(new Set(ids.values()).size, now.length)
    for (const c of [todo, doing, review, done]) if (ids.has(c.name)) assert.equal(ids.get(c.name), was.get(c.name), c.name)
  }
  assert.equal(idsOf([{ ...review, name: 'Checking' }]).get('Checking'), was.get('In Review'), 'a new name is the same column')
})

test('the hand-off facts read the same for any tracker', () => {
  const meta = parseMeta(BOARD_CONFIG, STATUSES)
  const board = { id: '42', name: 'Payments', sprint: { id: '8', name: 'Sprint 42' }, others: [], columns: meta.columns, unassigned: [], mine: [] }
  const ticket = { key: 'ENG-1', title: 't', url: ticketUrl('ENG-1'), column: 's1', type: 'story', updated: '' }
  const f = handoffFacts('jira', SITE_URL, ticket, board)
  assert.deepEqual(factLines(f), [
    'Ticket: ENG-1 (jira)',
    'Link: https://acme.atlassian.net/browse/ENG-1',
    'Site: https://acme.atlassian.net',
    'Status: To Do',
    'Board: Payments, Sprint 42',
  ])
  assert.ok(!factLines(handoffFacts('jira', SITE_URL, { ...ticket, column: '99' }, board)).some(l => l.startsWith('Status:')))
})

const ADF = {
  type: 'doc',
  content: [
    { type: 'paragraph', content: [{ type: 'text', text: 'Payouts fail in ' }, { type: 'mention', attrs: { text: '@Sam' } }, { type: 'text', text: "'s region." }] },
    { type: 'bulletList', content: [{ type: 'listItem', content: [{ type: 'paragraph', content: [{ type: 'text', text: 'see services/payouts/retry.ts' }] }] }] },
    { type: 'paragraph', content: [{ type: 'inlineCard', attrs: { url: 'https://github.com/acme/payouts/pull/9' } }] },
  ],
}

test('a description in Atlassian Document Format reads as plain lines', () => {
  assert.equal(adfText(ADF), "Payouts fail in @Sam's region.\nsee services/payouts/retry.ts\n\nhttps://github.com/acme/payouts/pull/9")
  assert.equal(adfText('  plain text  '), 'plain text')
  assert.equal(adfText(null), '')
})

test("a ticket's details: description, components and labels, the description cut short", async () => {
  const long = { type: 'doc', content: [{ type: 'paragraph', content: [{ type: 'text', text: 'x'.repeat(DESCRIPTION_MAX + 50) }] }] }
  const { fetch, calls } = fakeFetch({
    ...ANSWERS,
    '/rest/api/3/issue/ENG-7': { key: 'ENG-7', fields: { description: ADF, components: [{ name: 'payouts' }, {}], labels: ['backend'] } },
    '/rest/api/3/issue/ENG-8': { key: 'ENG-8', fields: { description: long } },
  })
  const jira = jiraClient({ config: CONFIG, fetch, log: quiet })
  const r = await jira.details('ENG-7')
  assert.ok(r.ok)
  assert.deepEqual(r.value.components, ['payouts'])
  assert.deepEqual(r.value.labels, ['backend'])
  assert.match(r.value.description, /^Payouts fail/)
  assert.ok(calls.some(c => c.url.includes('/rest/api/3/issue/ENG-7?fields=description%2Ccomponents%2Clabels') || c.url.includes('/rest/api/3/issue/ENG-7?fields=description,components,labels')))
  const cut = await jira.details('ENG-8')
  assert.ok(cut.ok)
  assert.equal(cut.value.description.length, DESCRIPTION_MAX)
  assert.equal((await jira.details('ENG-404')).ok, false)
})

test('an open ticket’s text asks Jira for every field with its name and type', async () => {
  const { fetch, calls } = fakeFetch({
    ...ANSWERS,
    '/issue/ENG-7/comment': { total: 0, comments: [] },
    '/issue/ENG-7?': {
      key: 'ENG-7',
      names: { customfield_1: 'Software engineer' },
      schema: { customfield_1: { type: 'user', custom: 'acme:userpicker' } },
      fields: { customfield_1: { displayName: 'Sam' } },
    },
  })
  const jira = jiraClient({ config: CONFIG, fetch, log: quiet })
  const r = await jira.text('ENG-7')
  assert.ok(r.ok)
  assert.deepEqual(r.value.fields.map(f => [f.name, f.value]), [['Software engineer', 'Sam']])
  const asked = new URL(calls.find(c => c.url.includes('/issue/ENG-7?'))?.url ?? '').searchParams
  assert.ok(asked.get('fields')?.split(',').includes('*all'))
  assert.deepEqual(asked.get('expand')?.split(',').sort(), ['names', 'schema'])
})

test('the scout reads the key, title, epic, components, labels and description', () => {
  const ticket = { key: 'ENG-7', title: 'Retry failed payouts', url: 'u', column: 'c', type: 'story', updated: '', parent: 'Payouts v2' }
  assert.equal(scoutText(ticket, { description: 'see retry.ts', components: ['payouts'], labels: [] }), 'ENG-7: Retry failed payouts\nEpic: Payouts v2\nComponents: payouts\n\nsee retry.ts')
  assert.equal(scoutText({ ...ticket, parent: undefined }, null), 'ENG-7: Retry failed payouts')
})


const transition = (id: string, to: string, name: string, fields: Record<string, unknown> = {}) => ({ id, name, to: { id: to, name }, isAvailable: true, fields })

test('a move takes the transition that reaches one of the column\'s statuses, and posts it', async () => {
  const { fetch, calls } = fakeFetch({ ...ANSWERS, '/issue/ENG-1/transitions': { transitions: [transition('11', '1', 'To Do'), transition('21', '3', 'In Progress')] } })
  const r = await jiraClient({ config: { ...CONFIG, kind: 'classic' }, fetch, log: quiet }).move('ENG-1', ['3'])
  assert.deepEqual(r, { ok: true, value: { status: 'In Progress' } })
  const [read, post] = calls
  assert.match(read.url, /\/rest\/api\/3\/issue\/ENG-1\/transitions\?expand=transitions\.fields$/)
  assert.equal(post.method, 'POST')
  assert.deepEqual(JSON.parse(post.body ?? ''), { transition: { id: '21' } })
})

test('columns read without their statuses are never kept as real ones, unless Jira refuses that read', async () => {
  const status: Record<string, number> = { '/rest/api/3/status': 503 }
  const { fetch } = fakeFetch(ANSWERS, { status })
  const jira = jiraClient({ config: CONFIG, fetch, log: quiet })
  assert.ok(!(await jira.board()).ok)
  delete status['/rest/api/3/status']
  const r = await jira.board()
  assert.ok(r.ok)
  assert.equal(startedColumn(r.value.columns)?.name, 'In Progress')
  assert.ok((await jiraClient({ config: CONFIG, fetch: fakeFetch(ANSWERS, { status: { '/rest/api/3/status': 403 } }).fetch, log: quiet }).board()).ok)
})

test('where a ticket stands is its status and assignee now, and an answer without a status is a failure', async () => {
  const issueOf = (assignee: unknown, status: unknown) => ({ fields: { assignee, status } })
  const { fetch } = fakeFetch({ ...ANSWERS, '/issue/ENG-1?fields=assignee,status': issueOf({ accountId: 'a1', displayName: 'Robin Vale' }, { id: '3' }), '/issue/ENG-2?': issueOf(null, { id: '1' }), '/issue/ENG-3?': issueOf(null, null) })
  const jira = jiraClient({ config: CONFIG, fetch, log: quiet })
  assert.deepEqual(await jira.standing('ENG-1'), { ok: true, value: { statusId: '3', assignee: { id: 'a1', name: 'Robin Vale' } } })
  assert.deepEqual(await jira.standing('ENG-2'), { ok: true, value: { statusId: '1', assignee: undefined } })
  assert.equal((await jira.standing('ENG-3')).ok, false)
  assert.equal((await jira.standing('ENG-9')).ok, false)
})

test('an assign puts the account on the issue, and a refusal says why', async () => {
  const { fetch, calls } = fakeFetch({ ...ANSWERS, '/issue/ENG-1/assignee': '' }, { status: { '/issue/ENG-1/assignee': 204 } })
  const jira = jiraClient({ config: { ...CONFIG, kind: 'classic' }, fetch, log: quiet })
  assert.deepEqual(await jira.assign('ENG-1', 'me-1'), { ok: true, value: null })
  const put = calls.find(c => c.url.endsWith('/rest/api/3/issue/ENG-1/assignee'))
  assert.equal(put?.method, 'PUT')
  assert.deepEqual(JSON.parse(put?.body ?? ''), { accountId: 'me-1' })
  const denied = fakeFetch({ ...ANSWERS }, { status: { '/issue/ENG-2/assignee': 403 } })
  const r = await jiraClient({ config: { ...CONFIG, kind: 'classic' }, fetch: denied.fetch, log: quiet }).assign('ENG-2', 'me-1')
  assert.equal(r.ok, false)
  assert.equal(r.ok ? '' : r.why, 'auth')
})

test('a move with no transition to the column, or only ones that ask for fields, is refused before anything is written', async () => {
  const none = fakeFetch({ '/transitions': { transitions: [transition('11', '1', 'To Do')] } })
  const r1 = await jiraClient({ config: { ...CONFIG, kind: 'classic' }, fetch: none.fetch, log: quiet }).move('ENG-1', ['5'])
  assert.equal(r1.ok, false)
  assert.equal(!r1.ok && r1.refused, 'no-transition')
  assert.ok(!none.calls.some(c => c.method === 'POST'))
  const resolution = { resolution: { required: true, name: 'Resolution', hasDefaultValue: false }, comment: { required: false, name: 'Comment' } }
  const fields = fakeFetch({ '/transitions': { transitions: [transition('61', '5', 'Done', resolution)] } })
  const r2 = await jiraClient({ config: { ...CONFIG, kind: 'classic' }, fetch: fields.fetch, log: quiet }).move('ENG-1', ['5'])
  assert.deepEqual(!r2.ok && [r2.refused, r2.fields], ['needs-fields', ['Resolution']])
  assert.ok(!fields.calls.some(c => c.method === 'POST'))
  const defaulted = { resolution: { required: true, name: 'Resolution', hasDefaultValue: true } }
  const either = fakeFetch({ '/transitions': { transitions: [transition('61', '5', 'Done', resolution), transition('62', '5', 'Done', defaulted)] } })
  const r3 = await jiraClient({ config: { ...CONFIG, kind: 'classic' }, fetch: either.fetch, log: quiet }).move('ENG-1', ['5'])
  assert.equal(r3.ok, true)
  assert.deepEqual(JSON.parse(either.calls.find(c => c.method === 'POST')?.body ?? ''), { transition: { id: '62' } })
})

test('a refusal that answers with a web page says its reason wasn’t JSON', async () => {
  const fetch: FetchLike = async () => ({ ok: false, status: 502, headers: { get: () => null }, text: async () => '<html>Bad gateway</html>' })
  const r = await jiraClient({ config: { ...CONFIG, kind: 'classic' }, fetch, log: quiet }).move('ENG-1', ['3'])
  assert.match(!r.ok ? r.err : '', /^HTTP 502 on .*: its reason wasn’t JSON$/)
})

test('a refusal whose body can’t be read still says so beside its status', async () => {
  const fetch: FetchLike = async () => ({ ok: false, status: 403, headers: { get: () => null }, text: async () => { throw new Error('socket closed') } })
  const r = await jiraClient({ config: { ...CONFIG, kind: 'classic' }, fetch, log: quiet }).move('ENG-1', ['3'])
  assert.match(!r.ok ? r.err : '', /^HTTP 403 on .*: its reason couldn’t be read, socket closed$/)
})

test("a move Jira refuses says Jira's reason, never the token", async () => {
  const fetch: FetchLike = async (_url, init) => {
    const post = init.method === 'POST'
    const body = post ? { errorMessages: ['You do not have permission to transition this issue.'], errors: {} } : { transitions: [transition('21', '3', 'In Progress')] }
    return { ok: !post, status: post ? 403 : 200, headers: { get: () => null }, text: async () => JSON.stringify(body) }
  }
  const r = await jiraClient({ config: { ...CONFIG, kind: 'classic' }, fetch, log: quiet }).move('ENG-1', ['3'])
  assert.equal(r.ok, false)
  assert.equal(!r.ok && r.why, 'auth')
  assert.match(!r.ok ? r.err : '', /HTTP 403 on \/rest\/api\/3\/issue\/ENG-1\/transitions: You do not have permission/)
  assert.ok(!JSON.stringify(r).includes('secret-token'))
})

test('a move or an assign that got no answer is looked for in Jira, and is unknown until it shows there', async () => {
  const standing: { now: unknown } = { now: null }
  const sent: string[] = []
  const reply = (status: number, body: unknown) => ({ ok: status < 400, status, headers: { get: () => null }, text: async () => JSON.stringify(body) })
  const fetch: FetchLike = async (url, init) => {
    if (init.method !== 'GET') {
      sent.push(init.method ?? '')
      throw new TypeError('fetch failed', { cause: new Error('socket hang up') })
    }
    if (url.includes('/transitions')) return reply(200, { transitions: [transition('21', '3', 'In Progress')] })
    return standing.now ? reply(200, { fields: standing.now }) : reply(503, {})
  }
  const jira = jiraClient({ config: { ...CONFIG, kind: 'classic' }, fetch, log: quiet })
  const both = async () => [await jira.move('ENG-1', ['3']), await jira.assign('ENG-1', 'me-1')]
  assert.deepEqual((await both()).map(r => [r.ok, !r.ok && r.isUnsure]), [[false, true], [false, true]])
  standing.now = { status: { id: '1' }, assignee: null }
  assert.deepEqual((await both()).map(r => [r.ok, !r.ok && r.isUnsure]), [[false, true], [false, true]], 'Jira may still do it after it was asked')
  standing.now = { status: { id: '3' }, assignee: { accountId: 'me-1', displayName: 'Me' } }
  assert.deepEqual(await both(), [{ ok: true, value: { status: 'In Progress' } }, { ok: true, value: null }])
  assert.deepEqual(sent, ['POST', 'PUT', 'POST', 'PUT', 'POST', 'PUT'], 'nothing is sent a second time')
})
