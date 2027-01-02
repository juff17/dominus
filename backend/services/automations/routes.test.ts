import assert from 'node:assert/strict'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { after, beforeEach, test } from 'node:test'
import type { HostResult } from '../../clients/forge/prs.ts'
import type { Board } from '../../clients/jira/tracker.ts'
import type { Context } from '../../server/context.ts'
import type { Problem, Request } from '../../server/http.ts'

const root = mkdtempSync(join(tmpdir(), 'automations-api-'))
after(() => rmSync(root, { recursive: true, force: true }))
process.env.XDG_RUNTIME_DIR = root
process.env.XDG_STATE_HOME = root
process.env.AGENT_HUB_SETTINGS = join(root, 'settings.json')
process.env.AGENT_HUB_LOG_DIR ??= root
const { logger } = await import('../../core/log.ts')
const { automationRoutes } = await import('./routes.ts')
const { automationsView } = await import('./rules.ts')
const { settingsRoutes } = await import('../settings/routes.ts')
const { aRule } = await import('../../settings/rule-fixtures.test.ts')
const { load, set } = await import('../../settings/settings.ts')
const { row } = await import('../../settings/catalog.ts')
type View = ReturnType<typeof automationsView>

const BOARD = { id: '42', name: 'Payments', sprint: null, others: 0, mine: [], unassigned: [], columns: [{ id: '2', name: 'In Review', phase: 'doing', statusIds: ['2', '7'] }] } as unknown as Board
const HOSTS = [{ forge: 'gh', host: 'github.com', me: 'jo', at: 1, ms: 1, ok: true, prs: [{ repo: 'acme/web', author: 'amy', createdAt: 1, reviews: { approvedBy: [], reviewers: [] } }] }] as unknown as HostResult[]

let board: Board | null = BOARD
const asked: string[] = []
const ctx = { log: logger('dominusd'), publish: () => {} } as unknown as Context
const src = {
  hosts: () => HOSTS,
  clones: () => new Map([['github.com/acme/docs', '/c/docs'], ['gitlab.com/acme/api', '/c/api']]),
  board: () => board,
  site: () => 'acme.atlassian.net',
  environments: () => [{ id: 'a1b2c3d4e5f6', name: 'QA' }],
  call: async (_f: string, _h: string, path: string) => {
    asked.push(path)
    if (path === 'users/kim') return { login: 'kim', type: 'User' }
    throw new Error('gh: Not Found (HTTP 404)')
  },
}
const table = [...automationRoutes(ctx, src).routes, ...settingsRoutes(ctx).routes]

async function call(method: string, path: string, body: unknown = {}): Promise<{ status: number; json: View & Record<string, unknown> }> {
  for (const r of table) {
    const m = r.method === method ? r.pattern.exec(path) : null
    if (!m) continue
    const params = Object.fromEntries(r.keys.map((k, i) => [k, decodeURIComponent(m[i + 1])]))
    return (await r.handler({ method, path, params, query: new URLSearchParams(), body: async () => body } as unknown as Request)) as never
  }
  throw new Error(`no route ${method} ${path}`)
}
const refused = (status: number, says: RegExp) => (err: Problem) => err.status === status && says.test([err.message, ...err.errors.map(e => e.message)].join(' '))
const put = (app: string, event: string, rules: unknown) => call('PUT', `/v1/automations/${app}/${event}`, { rules })
const rest = () => load().automations.find(r => r.id === 'github-comment-rest-fix')

beforeEach(() => {
  board = BOARD
  asked.length = 0
  set('automations', row('automations').default)
  set('automations.people', row('automations.people').default)
})

test('the view lists every app’s events with the starting rules, who was seen, the repos here and the board', async () => {
  const { json } = await call('GET', '/v1/automations')
  assert.deepEqual(json.apps.map(a => [a.id, a.where]), [['jira', []], ['github', ['github.com']], ['gitlab', []]])
  assert.deepEqual(json.people, { github: [{ name: 'amy', isBot: false }], gitlab: [] })
  assert.deepEqual(json.repos, { github: ['github.com/acme/docs', 'github.com/acme/web'], gitlab: [] })
  assert.deepEqual(json.board, { id: '42', name: 'Payments', columns: [{ id: '2', name: 'In Review' }] })
  assert.ok(json.rules.length > 20)
})

test('a reviewer’s rule offers your environments, and names one that was deleted', async () => {
  const envOf = (json: View) => json.apps.find(a => a.id === 'jira')?.groups.flatMap(g => g.topics).find(o => o.id === 'column-review')?.fields.find(f => f.of === 'env')?.options
  const first = await call('GET', '/v1/automations')
  assert.deepEqual(envOf(first.json), [{ value: '', label: 'No environment' }, { value: 'a1b2c3d4e5f6', label: 'QA' }])
  const asked = aRule('github', 'asked', 'me', 'review', { scope: 'both', env: 'ffffffffffff' })
  const { json } = await put('github', 'asked', [asked])
  assert.deepEqual(envOf(json)?.at(-1), { value: 'ffffffffffff', label: 'A deleted environment' })
})

test('changing one event saves it and leaves the others', async () => {
  const was = load().automations
  const amy = aRule('github', 'comment', '@amy', 'ignore')
  const { json } = await put('github', 'comment', [amy, rest()])
  assert.deepEqual(json.rules.filter(r => r.event === 'comment' && r.app === 'github').map(r => r.which), ['@amy', 'rest'])
  assert.deepEqual(load().automations.filter(r => r.id !== amy.id), was)
})

test('a person nobody checked is refused; once checked, they can be used', async () => {
  const kim = aRule('github', 'comment', '@kim', 'ignore')
  await assert.rejects(put('github', 'comment', [kim, rest()]), refused(422, /kim hasn’t been checked on GitHub/))
  const { json } = await call('POST', '/v1/automations/people', { app: 'github', name: 'kim' })
  assert.deepEqual(json, { status: 'found', name: 'kim', isBot: false, message: 'kim is on GitHub' })
  await put('github', 'comment', [kim, rest()])
  await put('github', 'answer', [aRule('github', 'answer', '@kim', 'leave'), load().automations.find(r => r.id === 'github-answer-rest-reply')])
  await call('POST', '/v1/automations/people', { app: 'github', name: 'kim' })
  assert.deepEqual(asked, ['users/kim'])
})

test('a person in a rule stays usable there even when the checked list is gone', async () => {
  await call('POST', '/v1/automations/people', { app: 'github', name: 'kim' })
  const kim = aRule('github', 'comment', '@kim', 'ignore')
  await put('github', 'comment', [kim, rest()])
  set('automations.people', row('automations.people').default)
  await put('github', 'comment', [{ ...kim, act: 'reply', gate: 'ask' }, rest()])
  assert.equal(load().automations.find(r => r.id === kim.id)?.act, 'reply')
})

test('a made-up name says so, and a forge that’s off isn’t asked', async () => {
  assert.equal((await call('POST', '/v1/automations/people', { app: 'github', name: 'nope' })).json.message, 'No GitHub user named nope')
  assert.equal((await call('POST', '/v1/automations/people', { app: 'gitlab', name: 'kim' })).json.status, 'off')
  await assert.rejects(call('POST', '/v1/automations/people', { app: 'jira', name: 'kim' }), refused(422, /app/))
  await assert.rejects(call('POST', '/v1/automations/people', { app: 'github' }), refused(422, /name/))
})

test('rules that don’t fit their event are refused whole, and nothing is saved', async () => {
  const was = load().automations
  const monitor = aRule('github', 'opened', 'me', 'monitor')
  const misshaped: unknown[] = [undefined, 'all', [null], [{ ...monitor, isOn: 'yes' }]]
  for (const rules of misshaped) await assert.rejects(put('github', 'opened', rules), refused(422, /^rules/), JSON.stringify(rules))
  const bad: unknown[] = [[{ ...monitor, act: 'merge' }], [aRule('gitlab', 'opened', 'me', 'monitor')], [aRule('github', 'run', 'me', 'watch')], [monitor, { ...monitor, id: 'twice' }]]
  for (const rules of bad) await assert.rejects(put('github', 'opened', rules), refused(422, /Not rules for Automations › GitHub › New PRs/), JSON.stringify(rules))
  await assert.rejects(put('github', 'starred', []), refused(404, /No automation called github\/starred/))
  assert.deepEqual(load().automations, was)
})

test('the last row can’t be dropped, nor a deployment loosened', async () => {
  await put('github', 'comment', [])
  assert.equal(rest()?.act, 'fix')
  const deploy = load().automations.find(r => r.id === 'github-deploy-rest-approve')
  await assert.rejects(put('github', 'deploy', [{ ...deploy, gate: 'auto' }]), refused(422, /Not rules/))
})

test('Jira: only columns on the picked board, and a rule whose column left the board can stay or go', async () => {
  const review = aRule('jira', 'column', '2', 'review', { board: '42' })
  await put('jira', 'column', [review])
  await assert.rejects(put('jira', 'column', [aRule('jira', 'column', '9', 'work', { board: '42' })]), refused(422, /isn’t on the board/))
  await assert.rejects(put('jira', 'column', [aRule('jira', 'column', '2', 'work', { board: '7' })]), refused(422, /isn’t on the board/))
  board = { ...BOARD, columns: [{ id: '3', name: 'Testing', phase: 'doing', statusIds: ['3'] }] } as unknown as Board
  await put('jira', 'column', [{ ...review, isOn: false }])
  assert.equal(load().automations.find(r => r.id === review.id)?.isOn, false)
  board = null
  await assert.rejects(put('jira', 'column', []), refused(409, /Pick a Jira board/))
})

test('Jira: a rule shows on its column under the id the column has now, once, and a save keeps what other sites have', async () => {
  const on = (which: string, more = {}) => ({ ...aRule('jira', 'column', which, 'review', { board: '42' }), ...more })
  const elsewhere = on('2', { id: 'there', site: 'other.atlassian.net' })
  set('automations', [on('s7', { isOn: false }), on('s2'), elsewhere, ...load().automations])
  const columns = (rules: readonly { event: string; which: string; isOn: boolean }[]) => rules.filter(r => r.event === 'column').map(r => [r.which, r.isOn])
  const { json } = await call('GET', '/v1/automations')
  assert.deepEqual(columns(json.rules), [['2', true]])
  const saved = await put('jira', 'column', json.rules.filter(r => r.event === 'column'))
  assert.deepEqual(columns(saved.json.rules), [['2', true]])
  assert.doesNotMatch(JSON.stringify(saved.json.rules), /other\.atlassian/)
  assert.deepEqual(load().automations.filter(r => r.event === 'column').map(r => [r.which, r.site]).sort(), [['2', undefined], ['2', 'other.atlassian.net']].sort())
})

test('another board’s rules are kept when this board’s change', async () => {
  const there = aRule('jira', 'column', '8', 'review', { board: '7' })
  set('automations', [there, ...load().automations])
  await put('jira', 'column', [])
  assert.deepEqual(load().automations.filter(r => r.event === 'column'), [there])
})

test('the settings API neither shows the rules nor changes or resets them', async () => {
  const { json } = await call('GET', '/v1/settings')
  assert.doesNotMatch(JSON.stringify(json), /"key":"automations/)
  const was = load().automations
  for (const key of ['automations', 'automations.people']) await assert.rejects(call('PATCH', '/v1/settings', { [key]: [] }), refused(422, /No setting/))
  await call('DELETE', '/v1/settings')
  assert.deepEqual(load().automations, was)
})
