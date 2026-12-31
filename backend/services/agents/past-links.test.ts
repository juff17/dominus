import assert from 'node:assert/strict'
import { test } from 'node:test'
import type { AgentPr } from '../../clients/forge/agent-prs.ts'
import { pastLinks, sessionLinksOf } from './past-links.ts'
import { NO_LINKS, keptPr } from './session-links.ts'
import { PROJECT, pullUrl } from '../../../tests/fixtures/names.ts'

type World = Parameters<typeof sessionLinksOf>[1]
const url = (number: number) => pullUrl(number)
const pr = (number: number, title = `PR ${number}`): AgentPr => ({ forge: 'gh', host: 'github.com', repo: PROJECT, number, url: url(number), title, ref: `#${number}` })
const site = (key: string) => `https://acme.atlassian.net/browse/${key}`
const links = (p: { jobId?: string; ticket?: string }, w: Partial<World> = {}, ticketUrl = site) =>
  pastLinks(sessionLinksOf({ jobId: '', ticket: '', ...p }, { kept: NO_LINKS, openPrsOf: () => [], linked: [], links: {}, ...w }), ticketUrl)

test('a merged PR stays linked, from the approvals that opened or pushed it', () => {
  const linked = [
    { url: url(7), title: 'Retry the login', ticket: 'AB-61' },
    { url: 'https://gitlab.example.com/g/web/-/merge_requests/3', title: '', ticket: 'AB-70' },
  ]
  const { prs, tickets } = links({ jobId: 'j', ticket: 'AB-61' }, { linked })
  assert.deepEqual(prs.map(p => [p.forge, p.repo, p.ref, p.title]), [['gl', 'g/web', '!3', ''], ['gh', PROJECT, '#7', 'Retry the login']])
  assert.deepEqual(tickets, [
    { key: 'AB-61', url: site('AB-61') },
    { key: 'AB-70', url: site('AB-70') },
  ])
})

test('a PR found more than once is listed once, open while a list has it, with a title when any source has one', () => {
  const linked = [{ url: `${url(7)}/`, title: 'Old title', ticket: '' }]
  const found = (open: AgentPr) => links({}, { openPrsOf: () => [open], linked }).prs.map(p => [p.title, p.state])
  assert.deepEqual(found(pr(7)), [['PR 7', 'open']])
  assert.deepEqual(found(pr(7, '')), [['Old title', 'open']])
})

test("PRs kept with a ticket are listed for the job that made them, not for the ticket's other agents", () => {
  const marked = { 'AB-61': { work: { name: 'w', at: 1, jobId: 'j-work', prs: [{ ...pr(8), state: 'merged' as const, at: 1 }] }, review: { name: 'r', at: 1, jobId: 'j-review' } } }
  assert.deepEqual(links({ jobId: 'j-work', ticket: 'AB-61' }, { links: marked }).prs, [{ ...pr(8), state: 'merged' }])
  assert.deepEqual(links({ jobId: 'j-review', ticket: 'AB-61' }, { links: marked }).prs, [])
})

test('what was saved while the agent ran is listed, and a PR last seen open that no list has is not called open', () => {
  const kept = {
    prs: [...keptPr(url(4), 'Kept', 'author', 'open'), ...keptPr(url(5), 'Ended', 'watcher', 'closed')],
    tickets: ['AB-9', 'AB-2'],
    monitors: [
      { description: 'PR #5', kind: 'pr-babysit', url: url(5), startedAt: 1 },
      { description: 'api logs', kind: 'log-watcher', url: '', startedAt: 2 },
    ],
  }
  const found = links({ ticket: 'AB-9' }, { kept })
  assert.deepEqual(found.prs.map(p => [p.ref, p.state]), [['#4', 'unknown'], ['#5', 'closed']])
  assert.deepEqual(found.tickets.map(x => x.key), ['AB-9', 'AB-2'])
  assert.deepEqual(found.monitors.map(m => m.description), ['api logs'], 'a PR monitor is listed as its PR')
})

test('a PR on its branch is carried as its own, and one it watched stays watched', () => {
  const kept = { ...NO_LINKS, prs: keptPr(url(5), '', 'watcher', 'open') }
  const all = sessionLinksOf({ jobId: '', ticket: '' }, { kept, openPrsOf: () => [pr(5), pr(6)], linked: [], links: {} })
  assert.deepEqual(all.prs.map(p => [p.ref, p.part]), [['#5', 'watcher'], ['#6', 'author']])
})

test('with no Jira site the ticket is named without a link, and nothing linked gives empty lists', () => {
  assert.deepEqual(links({ ticket: 'AB-61' }, {}, () => '').tickets, [{ key: 'AB-61', url: null }])
  assert.deepEqual(links({}), { prs: [], tickets: [], monitors: [] })
})
