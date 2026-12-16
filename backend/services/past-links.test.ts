import assert from 'node:assert/strict'
import { test } from 'node:test'
import type { AgentPr } from './monitors/agent-prs.ts'
import { type PastLinksWorld, pastLinks } from './past-links.ts'

const pr = (number: number, over: Partial<AgentPr> = {}): AgentPr => ({ forge: 'gh', host: 'github.com', repo: 'jl/gad', number, url: `https://github.com/jl/gad/pull/${number}`, title: `PR ${number}`, ref: `#${number}`, ...over })
const world = (over: Partial<PastLinksWorld> = {}): PastLinksWorld => ({ openPrs: [], linked: [], links: {}, ticketUrl: key => `https://acme.atlassian.net/browse/${key}`, ...over })

test('a merged PR stays linked, from the approvals that opened or pushed it', () => {
  const linked = [
    { url: 'https://github.com/jl/gad/pull/7', title: 'Retry the login', ticket: 'TB-61' },
    { url: 'https://gitlab.example.com/g/web/-/merge_requests/3', title: '', ticket: 'TB-70' },
  ]
  const { prs, tickets } = pastLinks({ jobId: 'j', ticket: 'TB-61' }, world({ linked }))
  assert.deepEqual(prs.map(p => [p.forge, p.repo, p.ref, p.title]), [['gl', 'g/web', '!3', ''], ['gh', 'jl/gad', '#7', 'Retry the login']])
  assert.deepEqual(tickets, [
    { key: 'TB-61', url: 'https://acme.atlassian.net/browse/TB-61' },
    { key: 'TB-70', url: 'https://acme.atlassian.net/browse/TB-70' },
  ])
})

test('a PR found more than once is listed once, with a title when any source has one', () => {
  const linked = [{ url: 'https://github.com/jl/gad/pull/7/', title: 'Old title', ticket: '' }]
  assert.deepEqual(pastLinks({ jobId: '', ticket: '' }, world({ openPrs: [pr(7)], linked })).prs, [pr(7)])
  assert.equal(pastLinks({ jobId: '', ticket: '' }, world({ openPrs: [pr(7, { title: '' })], linked })).prs[0].title, 'Old title')
})

test("PRs kept with a ticket are listed for the job that made them, not for the ticket's other agents", () => {
  const links = { 'TB-61': { work: { name: 'w', at: 1, jobId: 'j-work', prs: [{ ...pr(8), state: 'merged' as const, at: 1 }] }, review: { name: 'r', at: 1, jobId: 'j-review' } } }
  assert.deepEqual(pastLinks({ jobId: 'j-work', ticket: 'TB-61' }, world({ links })).prs, [pr(8)])
  assert.deepEqual(pastLinks({ jobId: 'j-review', ticket: 'TB-61' }, world({ links })).prs, [])
})

test('with no Jira site the ticket is named without a link, and nothing linked gives empty lists', () => {
  assert.deepEqual(pastLinks({ jobId: '', ticket: 'TB-61' }, world({ ticketUrl: () => '' })).tickets, [{ key: 'TB-61', url: null }])
  assert.deepEqual(pastLinks({ jobId: '', ticket: '' }, world()), { prs: [], tickets: [] })
})
