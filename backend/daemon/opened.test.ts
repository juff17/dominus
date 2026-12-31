import assert from 'node:assert/strict'
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { after, test } from 'node:test'
import type { Agent } from '../agents/classify.ts'
import type { Proposal } from '../agents/proposals.ts'
import type { AgentdState } from '../agents/tick.ts'
import type { HostResult } from '../services/monitors/forge.ts'
import type { Settings } from '../settings/catalog.ts'
import { rulesWith } from '../settings/rule-fixtures.test.ts'
import type { PrMark } from '../services/tickets/trail.ts'
import type { Tickets } from './tickets.ts'
import { LOGIN, ticketUrl } from '../../tests/fixtures/names.ts'

const root = mkdtempSync(join(tmpdir(), 'opened-'))
after(() => rmSync(root, { recursive: true, force: true }))
process.env.XDG_RUNTIME_DIR = root
process.env.XDG_STATE_HOME = root
process.env.AGENT_HUB_SETTINGS = join(root, 'settings.json')
process.env.AGENT_HUB_LOG_DIR ??= root
const { logger } = await import('../core/log.ts')
const { createContext } = await import('./context.ts')
const { agentTickets, openedTickets } = await import('./tickets.ts')
const { mergeCleanup } = await import('../services/merge-cleanup.ts')
const { reviewedUrls } = await import('../services/tickets/trail.ts')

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

test('a session outside a git repo lists the PRs it opened in the repos below it, and its next proposal is not filed under one of them', () => {
  const next: Proposal = { id: 'p', kind: 'open', status: 'pending', title: 'p', at: 1, claude_session: 'a1', pr: { forge: 'gitlab', repo: 'docs', ref: 'AB-9-x', number: '' } }
  const ctx = createContext(logger('dominusd'), () => [next])
  ctx.setState({ at: 1, agents: [parent] } as unknown as AgentdState)
  ctx.prsFrom(() => hosts)
  assert.deepEqual(ctx.snapshot().agents[0].prs, [])
  ctx.openedFrom(openedBy)
  const snap = ctx.snapshot()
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
  const ctx = createContext(logger('dominusd'))
  ctx.setState({ at: 1, agents: [parent, other] } as unknown as AgentdState)
  assert.deepEqual(ctx.snapshot().agents.map(a => a.tickets), [[], []])
  ctx.ticketsFrom(() => agentTickets(links, [parent, other], openedBy))
  assert.deepEqual(ctx.snapshot().agents.map(a => a.tickets), [['AB-9', 'AB-4', 'AB-5'], []])
})

test('a session that opened PRs on several branches closes only once every one of them merged', async () => {
  const ctx = createContext(logger('dominusd'))
  ctx.setState({ at: 1, agents: [parent] } as unknown as AgentdState)
  ctx.prsFrom(() => hosts)
  ctx.openedFrom(openedBy)
  const closed: string[] = []
  const quiet = { debug: () => {}, info: () => {}, warn: () => {}, error: () => {} }
  const c = mergeCleanup({
    settings: () => ({ automations: rulesWith({ 'gitlab-merged-session-close': { isOn: true } }) }) as unknown as Settings,
    git: () => ({ ok: false, out: '', err: '', code: 1 }) as never,
    note: () => {},
    log: quiet,
    agents: () => [parent],
    prsOf: ctx.listedPrsOf,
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
  const ctx = createContext(logger('dominusd'), () => waiting)
  ctx.setState({ at: 1, agents: [parent] } as unknown as AgentdState)
  ctx.prsFrom(() => [read])
  ctx.openedFrom(() => mine)
  const closed: string[] = []
  const quiet = { debug: () => {}, info: () => {}, warn: () => {}, error: () => {} }
  const c = mergeCleanup({
    settings: () => ({ automations: rulesWith({ 'gitlab-merged-session-close': { isOn: true } }) }) as unknown as Settings,
    git: () => ({ ok: false, out: '', err: '', code: 1 }) as never,
    note: () => {},
    log: quiet,
    agents: () => [parent],
    prsOf: ctx.workPrsOf,
    pickOf: () => undefined,
    isOpeningPr: ctx.isOpeningPr,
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
  const ctx = createContext(logger('dominusd'), () => [])
  const at = (host: object) => {
    ctx.prsFrom(() => [{ ...hosts[0], prs: [], ...host } as unknown as HostResult])
    return ctx.isOpeningPr(parent)
  }
  ctx.openedFrom(() => [{ url: mr('o/web', 5).url, ticket: '', at: 60_000 }])
  assert.equal(at({ ok: false, at: 900_000 }), true)
  assert.equal(at({ at: 119_000 }), true)
  assert.equal(at({ at: 120_000 }), false)
  assert.equal(at({ host: 'other.example', at: 1 }), false)
})

test('a reviewer closes when the PR it reviews merges, whether it was started on the PR or on its ticket', async () => {
  const started = (id: string, prompt: string) => ({ ...parent, id, jobId: `job-${id}`, prompt }) as Agent
  const agents = [
    started('by-pr', `/dominus:check ${mr('o/api', 4).url} --review-only --feedback`),
    started('by-ticket', '/dominus:check https://acme.atlassian.net/browse/AB-4'),
    started('other-pr', `/dominus:check ${mr('o/web', 5).url} --review-only`),
    started('never-listed', `/dominus:check ${mr('o/api', 99).url} --review-only`),
  ]
  const mark = { ...mr('o/api', 4), ref: '!4', state: 'open', at: 1 } as PrMark
  const links = { 'AB-4': { work: { name: 'w', at: 1, jobId: 'gone', prs: [mark] }, review: { name: 'r', at: 1, jobId: 'job-by-ticket' } } }
  const ctx = createContext(logger('dominusd'))
  ctx.setState({ at: 1, agents } as unknown as AgentdState)
  ctx.prsFrom(() => hosts)
  ctx.reviewedFrom(a => reviewedUrls(links, a))
  assert.deepEqual(agents.map(a => ctx.workPrsOf(a).map(p => p.ref)), [['!4'], ['!4'], ['!5'], []])
  assert.deepEqual(ctx.snapshot().agents.map(a => a.prs), [[], [], [], []], 'a reviewed PR is not listed as the reviewer’s own')
  const closed: string[] = []
  const quiet = { debug: () => {}, info: () => {}, warn: () => {}, error: () => {} }
  const c = mergeCleanup({
    settings: () => ({ automations: rulesWith({ 'gitlab-merged-session-close': { isOn: true } }) }) as unknown as Settings,
    git: () => ({ ok: false, out: '', err: '', code: 1 }) as never,
    note: () => {},
    log: quiet,
    agents: () => agents,
    prsOf: ctx.workPrsOf,
    pickOf: () => undefined,
    isOpeningPr: ctx.isOpeningPr,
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
  assert.deepEqual(closed, ['by-pr', 'by-ticket'])
})

test('a session on main works on your PR from main, not on someone else’s', () => {
  const cwd = join(root, 'clone')
  mkdirSync(join(cwd, '.git'), { recursive: true })
  writeFileSync(join(cwd, '.git', 'config'), '[remote "origin"]\n\turl = git@gitlab.com:o/api.git\n')
  const onMain = { ...parent, cwd, branch: 'main' } as Agent
  const theirs = { ...mr('o/api', 8), head: 'main', mine: false }
  const ctx = createContext(logger('dominusd'))
  ctx.prsFrom(() => [{ ...hosts[0], prs: [theirs, { ...mr('o/api', 9), head: 'main', mine: true }] } as unknown as HostResult])
  assert.deepEqual(ctx.prsOf(onMain).map(p => p.ref), ['!8', '!9'])
  assert.deepEqual(ctx.workPrsOf(onMain).map(p => p.ref), ['!9'])
  assert.deepEqual(ctx.workPrsOf({ ...onMain, prompt: `/dominus:check ${theirs.url} --review-only` }).map(p => p.ref), ['!8', '!9'])
  assert.deepEqual(ctx.workPrsOf({ ...onMain, prompt: `/dominus:pr-babysit ${mr('o/api', 7).url}` }), [], 'a monitor of another PR only runs in that folder')
})

test('a ticket’s worker is not counted as a reviewer of its PRs', () => {
  const mark = { ...mr('o/api', 4), ref: '!4', state: 'open', at: 1 } as PrMark
  const links = { 'AB-4': { work: { name: 'parent', at: 1, jobId: 'job-1', prs: [mark] } } }
  assert.deepEqual(reviewedUrls(links, parent), [])
})
