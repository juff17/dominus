import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { ok, fail, NOW, min, hour, day, HOME, agent, counts, ghPr, glPr } from '../world.mjs'

export const said = (isOk, message) => ok({ isOk, tone: isOk ? 'ok' : 'bad', message })
export const DOWN = { status: 0, type: '', body: { title: 'fetch failed' } }
export const SHOT = { status: 200, type: 'image/png', bytes: readFileSync(join(import.meta.dirname, 'tickets-shot.png')).toString('base64') }
export const DEV = { id: 'u-dev', name: 'dev' }

export const COLUMNS = [
  { id: '0', name: 'To do', phase: 'todo', statusIds: ['1'], started: false },
  { id: '1', name: 'In progress', phase: 'doing', statusIds: ['3'], started: true },
  { id: '2', name: 'In review', phase: 'doing', statusIds: ['4'], started: true },
  { id: '3', name: 'Done', phase: 'done', statusIds: ['5'], started: false },
]
export const SPRINT = { id: '42', name: 'Sprint 42', starts: '2026-12-14T09:00:00.000Z', ends: '2026-12-28T17:00:00.000Z' }

const none = { work: null, review: null, test: null }
export const ticket = (n, title, column, o = {}) => {
  const { agents, ...rest } = o
  return {
    key: `ENG-${n}`, title, url: `https://acme.atlassian.net/browse/ENG-${n}`, column, type: 'story', priority: 'Medium', updated: new Date(hour(3)).toISOString(), lane: 'mine', assignee: DEV,
    isMoving: false, startFailed: null, pr: null, ended: {}, ...rest, agents: { ...none, ...agents },
  }
}
export const free = (n, title, o = {}) => ticket(n, title, '0', { lane: 'unassigned', assignee: undefined, ...o })
export const ended = (how, at, o = {}) => ({ id: `p-${how}-${at}`, how, at, branch: '', hasFolder: true, ...o })

const passed = { state: 'passed', job: '', done: 12, total: 12 }
const asked = { approvedBy: [], required: 1, changes: false, waiting: true, threads: 0, reviewers: ['amy'] }
export const prOf = (pr, o = {}) => ({ url: pr.url, ref: pr.ref, repo: pr.repo, title: pr.title, state: 'open', at: hour(2), isDraft: false, isLive: true, pipeline: passed, reviews: asked, behind: null, hasConflict: false, monitors: [], ...o })
export const gh = (repo, n, title, o) => prOf(ghPr(repo, n, title), o)
export const gl = (repo, n, title, o) => prOf(glPr(repo, n, title), o)
export const approved = (...by) => ({ ...asked, approvedBy: by, waiting: false })
export const running = { state: 'running', job: '', done: 7, total: 12 }

export const PR_412 = gh('api', 231, 'Retry failed checkouts with backoff', { pipeline: running, monitors: [{ key: 'a-mon-231:b1', kind: 'pr', state: 'watching' }] })
export const PR_398 = gl('billing', 128, 'Round invoices once, at the end', { pipeline: { ...passed, done: 9, total: 9 }, reviews: { ...asked, required: 2 } })

export const tickets = () => [
  free(436, 'Let admins export the audit log', { type: 'story', priority: 'High', parent: 'Audit trail', points: 5 }),
  free(437, 'Webhook retries ignore the Retry-After header', { type: 'bug', priority: 'Medium', parent: 'Webhooks', points: 2 }),
  free(439, 'Drop the old rates table', { type: 'task', priority: 'Low', parent: 'Billing cleanup', points: 1 }),
  ticket(430, 'Show the refund reason on the order page', '0', { priority: 'High', parent: 'Refunds', points: 3 }),
  ticket(431, 'Warn before an API key expires', '0', { priority: 'Medium', parent: 'API keys', points: 2 }),
  ticket(412, 'Retry failed checkouts with backoff', '1', { priority: 'Highest', parent: 'Checkout reliability', points: 3, agents: { work: 'a-checkout' }, pr: PR_412 }),
  ticket(420, 'Rate limit the webhook sender', '1', { parent: 'Webhooks', points: 5, agents: { work: 'a-limits' } }),
  ticket(398, 'Round invoices once, at the end', '2', { type: 'bug', priority: 'High', parent: 'Billing cleanup', points: 2, agents: { review: 'a-review' }, pr: PR_398, ended: { work: ended('finished', hour(20), { branch: 'ENG-398-invoice-rounding' }) } }),
  ticket(405, 'Cache the plan limits', '2', { type: 'task', parent: 'Billing cleanup', points: 1, pr: gh('api', 226, 'Cache the plan limits', { reviews: approved('sam') }), ended: { work: ended('finished', day(1), { branch: 'ENG-405-cache-plan-limits' }) } }),
  ticket(389, 'Set the session cookie path', '3', { type: 'bug', parent: 'Login', points: 1, pr: gh('api', 217, 'Set the session cookie path', { state: 'merged', isLive: false }) }),
  ticket(381, 'Show the card brand at checkout', '3', { parent: 'Checkout reliability', points: 2, pr: gh('web', 190, 'Show the card brand at checkout', { state: 'merged', isLive: false }) }),
]

const worker = (id, key, title, o) => agent({ id, title: `${key}: ${title}`, role: 'worker', prompt: `/dominus:ticket-work https://acme.atlassian.net/browse/${key}`, tickets: [key], ...o })
export const limits = () => worker('a-limits', 'ENG-420', 'Rate limit the webhook sender', { repo: 'api', branch: 'ENG-420-webhook-rate-limit', state: 'working', cmd: 'Edit(src/webhooks/sender.ts)', stateSince: min(4), since: min(31), recap: 'Adding a token bucket to the webhook sender, one bucket for each tenant. Next: a test that sends 200 events at once.', last: { who: 'agent', text: 'The bucket is in. Writing the test now.' } })

export const view = (o = {}) => ({
  missing: [], setup: { env: { JIRA_SITE: true, JIRA_EMAIL: true, JIRA_API_TOKEN: true, JIRA_TOKEN_KIND: true }, envFile: '/home/dev/.config/dominus/.env', board: '42', boardName: 'Payments', mcp: true, check: { state: 'ok', name: 'dev' } },
  fetch: { state: 'idle', at: min(2) }, fetchedAt: min(2), me: DEV, showDone: false, board: { id: '42', name: 'Payments', sprint: SPRINT, next: null, others: [], columns: COLUMNS }, links: {}, sessions: {}, opened: {}, tickets: tickets(), ...o,
})

export const addAgents = (w, ...list) => {
  w.snapshot.agents.push(...list)
  w.snapshot.counts = counts(w.snapshot.agents)
}
export const ticketsWorld = w => {
  addAgents(w, limits())
  w.replies['GET /v1/tickets'] = ok(view())
  w.replies['POST /v1/tickets/refresh'] = said(true, '')
}
export const show = (w, o) => { w.replies['GET /v1/tickets'] = ok(view(o)) }
export const withTickets = (w, change) => { const list = tickets(); change(list); show(w, { tickets: list }) }
export const patch = (list, key, o) => Object.assign(list.find(t => t.key === key), o)
export { ok, fail, NOW, min, hour, day, HOME, agent }
