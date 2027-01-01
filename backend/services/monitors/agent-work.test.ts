import assert from 'node:assert/strict'
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { after, test } from 'node:test'
import type { Agent } from '../../agents/classify.ts'
import type { Proposal } from '../../agents/proposals.ts'
import type { AgentdState } from '../../agents/tick.ts'
import type { HostResult } from '../../clients/forge/prs.ts'
import type { Settings } from '../../settings/catalog.ts'
import { rulesWith } from '../../settings/rule-fixtures.test.ts'
import type { PrMark } from '../tickets/trail.ts'
import { LOGIN, ticketUrl } from '../../../tests/fixtures/names.ts'
import type { Tickets } from '../tickets/open.ts'

const root = mkdtempSync(join(tmpdir(), 'opened-'))
after(() => rmSync(root, { recursive: true, force: true }))
process.env.XDG_RUNTIME_DIR = root
process.env.XDG_STATE_HOME = root
process.env.AGENT_HUB_SETTINGS = join(root, 'settings.json')
process.env.AGENT_HUB_LOG_DIR ??= root
const { agentPrs } = await import('./agent-work.ts')
const { buildSnapshot } = await import('../../daemon/snapshot.ts')
const { NO_LINKS } = await import('../agents/session-links.ts')
const { openedTickets } = await import('../tickets/view.ts')
const { agentTickets } = await import('../tickets/open.ts')
const { mergeCleanup } = await import('./merge-cleanup.ts')
const noGit = { git: async () => ({ ok: false, out: '', err: '', exit: 1 }), removals: join(root, 'removals') }
const { reviewedUrls } = await import('../tickets/trail.ts')

const parent = { id: 'a1', kind: 'bg', title: 'parent', jobId: 'job-1', cwd: root, branch: '', repo: '', monitors: [], state: 'idle' } as unknown as Agent
const mr = (repo: string, number: number) => ({ forge: 'gl', host: 'gitlab.com', repo, number, head: `AB-${number}-x`, title: repo, url: `https://gitlab.com/${repo}/-/merge_requests/${number}` })
const hosts = [{ forge: 'gl', host: 'gitlab.com', me: LOGIN, at: 1, ms: 1, ok: true, prs: [mr('o/api', 4), mr('o/web', 5), mr('o/other', 6)] }] as unknown as HostResult[]
const opened = [
  { url: mr('o/api', 4).url, ticket: 'AB-4', at: 0 },
  { url: mr('o/web', 5).url, ticket: 'AB-5', at: 0 },
  { url: mr('o/web', 7).url, ticket: 'AB-5', at: 0 },
  { url: mr('o/web', 8).url, ticket: '', at: 0 },
]
const openedBy = (id: string) => (id === 'a1' ? opened : [])

type Linked = Partial<Parameters<typeof agentPrs>[0]> & { ticketsOf?: () => Record<string, string[]> }
function linked({ ticketsOf = () => ({}), ...o }: Linked) {
  const w = { hosts: () => hosts, openedBy: () => [], reviewedBy: () => [], proposals: () => [], ...o }
  const prs = agentPrs(w)
  const links = { prsOf: prs.prsOf, listedPrsOf: prs.listedPrsOf, prOf: prs.prOf, openersOf: () => [], ticketsOf, linksOf: () => NO_LINKS, closesOf: () => null }
  const snapshot = (...agents: Agent[]) => buildSnapshot({ state: { at: 1, agents } as AgentdState, proposals: w.proposals(), steppedAt: 0 }, links)
  return { ...prs, snapshot }
}

test('a session outside a git repo lists the PRs it opened in the repos below it, and its next proposal is not filed under one of them', () => {
  const next: Proposal = { id: 'p', kind: 'open', status: 'pending', title: 'p', at: 1, claude_session: 'a1', pr: { forge: 'gitlab', repo: 'docs', ref: 'AB-9-x', number: '' } }
  const proposals = () => [next]
  assert.deepEqual(linked({ proposals }).snapshot(parent).agents[0].prs, [])
  const snap = linked({ proposals, openedBy }).snapshot(parent)
  assert.deepEqual(snap.agents[0].prs.map(p => [p.repo, p.ref]), [['o/api', '!4'], ['o/web', '!5']])
  assert.equal(snap.proposals[0].work.mr, null)
})

test("a session's opened tickets are listed once each, without the one it was started on", () => {
  const tickets = (links: object) => ({ m: { links, agents: [parent] }, svc: { url: (key: string) => `https://acme.atlassian.net/browse/${key}` } }) as unknown as Tickets
  const keys = (links: object) => openedTickets(tickets(links), [parent, { id: 'a2' }], openedBy)
  assert.deepEqual(keys({}), { a1: [{ key: 'AB-4', url: ticketUrl('AB-4') }, { key: 'AB-5', url: ticketUrl('AB-5') }] })
  assert.deepEqual(keys({ 'AB-4': { work: { name: 'x', at: 1, jobId: 'job-1' } } }).a1.map(x => x.key), ['AB-5'])
})

test("each agent carries its ticket first, then the ones it opened, once each, and the snapshot lists them", () => {
  const links = { 'AB-9': { work: { name: 'x', at: 1, jobId: 'job-1' } }, 'AB-4': { review: { name: 'x', at: 1, jobId: 'job-2' } } }
  const other = { ...parent, id: 'a2', jobId: 'job-3' }
  assert.deepEqual(agentTickets(links, [parent, other], openedBy), { a1: ['AB-9', 'AB-4', 'AB-5'] })
  const { snapshot } = linked({ ticketsOf: () => agentTickets(links, [parent, other], openedBy) })
  assert.deepEqual(snapshot(parent, other).agents.map(a => a.tickets), [['AB-9', 'AB-4', 'AB-5'], []])
})

test('a session that opened PRs on several branches closes only once every one of them merged', async () => {
  const prs = linked({ openedBy })
  const closed: string[] = []
  const quiet = { debug: () => {}, info: () => {}, warn: () => {}, error: () => {} }
  const c = mergeCleanup({
    settings: () => ({ automations: rulesWith({ 'gitlab-merged-session-close': { isOn: true } }) }) as unknown as Settings,
    ...noGit,
    note: () => {},
    log: quiet,
    agents: () => [parent],
    prsOf: prs.listedPrsOf,
    pickOf: () => undefined,
    isOpeningPr: () => false,
    hasProposal: () => false,
    closable: () => 'yes' as never,
    close: async a => {
      closed.push(a.id)
      return { isOk: true, message: '' } as never
    },
    babysitLive: () => false,
    file: join(root, 'merge-cleanup.json'),
    now: () => 1000,
  })
  await c.tick()
  await c.gone({ pr: { ...mr('o/api', 4), forge: 'gl' } as never, state: 'merged' })
  assert.deepEqual(closed, [])
  await c.gone({ pr: { ...mr('o/web', 5), forge: 'gl' } as never, state: 'merged' })
  assert.deepEqual(closed, ['a1'])
})

test('a session whose first PR merged stays open while its other PRs wait in Approvals, and until an approved one is listed', async () => {
  const MIN = 60_000
  const proposal = (id: string, more: Partial<Proposal> = {}): Proposal => ({ id, kind: 'open', status: 'pending', title: id, at: 1, claude_session: 'a1', ...more })
  let waiting: Proposal[] = [proposal('p1')]
  const mine = [{ url: mr('o/api', 4).url, ticket: 'AB-4', at: MIN }]
  let read = { ...hosts[0], at: 10 * MIN, prs: [mr('o/api', 4)] } as unknown as HostResult
  const prs = linked({ hosts: () => [read], openedBy: () => mine, proposals: () => waiting })
  const closed: string[] = []
  const quiet = { debug: () => {}, info: () => {}, warn: () => {}, error: () => {} }
  const c = mergeCleanup({
    settings: () => ({ automations: rulesWith({ 'gitlab-merged-session-close': { isOn: true } }) }) as unknown as Settings,
    ...noGit,
    note: () => {},
    log: quiet,
    agents: () => [parent],
    prsOf: prs.workPrsOf,
    pickOf: () => undefined,
    isOpeningPr: prs.isOpeningPr,
    hasProposal: a => waiting.some(p => p.claude_session === a.id),
    closable: () => 'yes' as never,
    close: async a => {
      closed.push(a.id)
      return { isOk: true, message: '' } as never
    },
    babysitLive: () => false,
    file: join(root, 'merge-cleanup-waiting.json'),
    now: () => 1000,
  })
  await c.tick()
  read = { ...read, prs: [] }
  await c.gone({ pr: { ...mr('o/api', 4), forge: 'gl' } as never, state: 'merged' })
  assert.deepEqual(closed, [], 'a PR waits in Approvals')

  waiting = []
  mine.push({ url: mr('o/web', 5).url, ticket: 'AB-5', at: 11 * MIN })
  await c.tick()
  assert.deepEqual(closed, [], 'approved, and the last read is older than the PR')

  read = { ...read, at: 13 * MIN, prs: [mr('o/web', 5)] } as unknown as HostResult
  await c.tick()
  assert.deepEqual(closed, [], 'listed and still open')

  read = { ...read, prs: [] }
  waiting = [proposal('p2', { kind: 'jira' }), proposal('p3', { claude_session: 'a2' })]
  await c.gone({ pr: { ...mr('o/web', 5), forge: 'gl' } as never, state: 'merged' })
  assert.deepEqual(closed, [], 'a Jira comment waits in Approvals')

  waiting = waiting.slice(1)
  await c.tick()
  assert.deepEqual(closed, ['a1'], 'only a proposal of its own holds a session')
})

test('a PR just opened on a host that can’t be read holds its session, and one that never got listed doesn’t', () => {
  const justOpened = () => [{ url: mr('o/web', 5).url, ticket: '', at: 60_000 }]
  const at = (host: object) => linked({ hosts: () => [{ ...hosts[0], prs: [], ...host } as unknown as HostResult], openedBy: justOpened }).isOpeningPr(parent)
  assert.equal(at({ ok: false, at: 900_000 }), true)
  assert.equal(at({ at: 119_000 }), true)
  assert.equal(at({ at: 120_000 }), false)
  assert.equal(at({ host: 'other.example', at: 1 }), false)
})

test('a reviewer closes when the PR it reviews merges, whether it was started on the PR or on its ticket', async () => {
  const started = (id: string, prompt: string) => ({ ...parent, id, jobId: `job-${id}`, prompt, role: 'reviewer' }) as Agent
  const agents = [
    started('by-link', `${mr('o/api', 4).url} --review-only --feedback`),
    started('by-pr', `/dominus:check ${mr('o/api', 4).url} --review-only --feedback`),
    started('by-ticket', '/dominus:check https://acme.atlassian.net/browse/AB-4'),
    started('other-pr', `/dominus:check ${mr('o/web', 5).url} --review-only`),
    started('never-listed', `/dominus:check ${mr('o/api', 99).url} --review-only`),
  ]
  const mark = { ...mr('o/api', 4), ref: '!4', state: 'open', at: 1 } as PrMark
  const links = { 'AB-4': { work: { name: 'w', at: 1, jobId: 'gone', prs: [mark] }, review: { name: 'r', at: 1, jobId: 'job-by-ticket' } } }
  const prs = linked({ reviewedBy: a => reviewedUrls(links, a) })
  assert.deepEqual(agents.map(a => prs.workPrsOf(a).map(p => p.ref)), [['!4'], ['!4'], ['!4'], ['!5'], []])
  assert.deepEqual(prs.snapshot(...agents).agents.map(a => a.prs), [[], [], [], [], []], 'a reviewed PR is not listed as the reviewer’s own')
  const closed: string[] = []
  const quiet = { debug: () => {}, info: () => {}, warn: () => {}, error: () => {} }
  const c = mergeCleanup({
    settings: () => ({ automations: rulesWith({ 'gitlab-merged-session-close': { isOn: true } }) }) as unknown as Settings,
    ...noGit,
    note: () => {},
    log: quiet,
    agents: () => agents,
    prsOf: prs.workPrsOf,
    pickOf: () => undefined,
    isOpeningPr: prs.isOpeningPr,
    hasProposal: () => false,
    closable: () => 'yes' as never,
    close: async a => {
      closed.push(a.id)
      return { isOk: true, message: '' } as never
    },
    babysitLive: () => false,
    file: join(root, 'merge-cleanup-reviewers.json'),
    now: () => 1000,
  })
  await c.tick()
  assert.deepEqual(closed, [])
  await c.gone({ pr: { ...mr('o/api', 4), forge: 'gl' } as never, state: 'merged' })
  assert.deepEqual(closed, ['by-link', 'by-pr', 'by-ticket'])
})

test('a session on main works on your PR from main, not on someone else’s', () => {
  const cwd = join(root, 'clone')
  mkdirSync(join(cwd, '.git'), { recursive: true })
  writeFileSync(join(cwd, '.git', 'config'), '[remote "origin"]\n\turl = git@gitlab.com:o/api.git\n')
  const onMain = { ...parent, cwd, branch: 'main' } as Agent
  const theirs = { ...mr('o/api', 8), head: 'main', mine: false }
  const prs = linked({ hosts: () => [{ ...hosts[0], prs: [theirs, { ...mr('o/api', 9), head: 'main', mine: true }] } as unknown as HostResult] })
  assert.deepEqual(prs.prsOf(onMain).map(p => p.ref), ['!8', '!9'])
  assert.deepEqual(prs.workPrsOf(onMain).map(p => p.ref), ['!9'])
  assert.deepEqual(prs.workPrsOf({ ...onMain, prompt: `/dominus:check ${theirs.url} --review-only` }).map(p => p.ref), ['!8', '!9'])
  assert.deepEqual(prs.workPrsOf({ ...onMain, prompt: `/dominus:pr-babysit ${mr('o/api', 7).url}` }), [], 'a monitor of another PR only runs in that folder')
})

test('a ticket’s worker is not counted as a reviewer of its PRs', () => {
  const mark = { ...mr('o/api', 4), ref: '!4', state: 'open', at: 1 } as PrMark
  const links = { 'AB-4': { work: { name: 'parent', at: 1, jobId: 'job-1', prs: [mark] } } }
  assert.deepEqual(reviewedUrls(links, parent), [])
})

test('after a /clear a session keeps the PRs it opened, its tickets and its proposals', () => {
  const cleared = { ...parent, id: 'a1-cleared', formerIds: ['a1'] } as Agent
  const proposal = (kind: string): Proposal => ({ id: kind, kind, status: 'pending', title: kind, at: 1, claude_session: 'a1' })
  const waiting = [proposal('open')]
  const prs = linked({ hosts: () => [{ ...hosts[0], at: 120_000 }], openedBy, proposals: () => waiting })
  assert.deepEqual(prs.workPrsOf(cleared).map(p => p.ref), ['!4', '!5'])
  assert.deepEqual(agentTickets({}, [cleared], openedBy), { 'a1-cleared': ['AB-4', 'AB-5'] })
  const tickets = { m: { links: {}, agents: [cleared] }, svc: { url: () => '' } } as unknown as Tickets
  assert.deepEqual(openedTickets(tickets, [cleared], openedBy)['a1-cleared']?.map(x => x.key), ['AB-4', 'AB-5'])
  assert.equal(prs.snapshot(cleared).proposals[0].agentId, 'a1-cleared')
  assert.deepEqual([prs.isOpeningPr(cleared), linked({ hosts: () => [{ ...hosts[0], at: 120_000 }], openedBy }).isOpeningPr(cleared)], [true, false])
})
