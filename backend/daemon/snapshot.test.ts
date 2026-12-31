import assert from 'node:assert/strict'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { after, test } from 'node:test'

import type { Proposal } from '../agents/proposals.ts'
import type { AgentdState } from '../agents/tick.ts'
import type { SnapshotLinks } from './snapshot.ts'
import { APP_PROJECT, pullUrl } from '../../tests/fixtures/names.ts'

const TMP = mkdtempSync(join(tmpdir(), 'snapshot-test-'))
after(() => rmSync(TMP, { recursive: true, force: true }))
process.env.XDG_RUNTIME_DIR = TMP
process.env.XDG_STATE_HOME = TMP
process.env.AGENT_HUB_SETTINGS = join(TMP, 'settings.json')
const { buildSnapshot, staleness } = await import('./snapshot.ts')
const { summary } = await import('../services/approvals/summary.ts')
const { NO_LINKS } = await import('../services/agents/session-links.ts')
const { onApprovals } = await import('../agents/proposals.ts')

const NONE: SnapshotLinks = { prsOf: () => [], listedPrsOf: () => [], ticketsOf: () => ({}), openersOf: () => [], prOf: () => null, linksOf: () => NO_LINKS, closesOf: () => null }
const shown = (state: AgentdState | null, proposals: Proposal[], links: Partial<SnapshotLinks> = {}) => buildSnapshot({ state, proposals, steppedAt: 0, revs: () => ({}) }, { ...NONE, ...links })
const proposal = (id: string, kind: string, status: Proposal['status'] = 'pending'): Proposal => ({ id, kind, status, title: id, at: 1 })

test('manual jobs and deployments wait on Monitors only; retries, pushes and notices stay in Approvals', () => {
  const ps = [proposal('m', 'manual'), proposal('d', 'deploy'), proposal('r', 'retry'), proposal('p', 'push'), proposal('n', 'notice'), proposal('h', 'retry', 'handed')]
  assert.deepEqual(
    ps.filter(onApprovals).map(p => p.id),
    ['r', 'p', 'n'],
  )
  const snap = shown(null, ps)
  assert.equal(snap.counts.proposals, 3)
  assert.deepEqual(
    snap.proposals.map(p => [p.id, p.isOnApprovals]),
    [
      ['m', false],
      ['d', false],
      ['r', true],
      ['p', true],
      ['n', true],
    ],
  )
})

test('an approval previews the text it would post on one line, else why it asks', () => {
  const preview = (o: Partial<Proposal>) => shown(null, [{ ...proposal('x', 'reply'), ...o }]).proposals[0].preview
  assert.equal(preview({ body: 'Fixed.\n\n  See 8f21c3a.', briefing: 'amy asked' }), 'Fixed. See 8f21c3a.')
  assert.equal(preview({ body: '  ', briefing: 'amy asked' }), 'amy asked')
  assert.equal(preview({ job: { name: 'unit', reason: 'timed out' } }), 'timed out')
  assert.equal(preview({}), '')
  assert.equal(preview({ body: 'x'.repeat(500) }).length, 200)
})

test("the rows are stale once the watch's last step is a few ticks old", () => {
  assert.equal(staleness(95_000, 100_000), '')
  assert.equal(staleness(95_000, 130_000), 'dominusd last looked 35s ago')
})

test("each agent carries the PRs its prsOf finds, and none without one", () => {
  const agent = { id: 'a1', cwd: '/r/app', branch: 'AB-1-fix', monitors: [], state: 'idle' } as unknown as import('../agents/classify.ts').Agent
  const state = { at: 1, agents: [agent] } as unknown as import('../agents/tick.ts').AgentdState
  const found = [{ forge: 'gh' as const, host: 'github.com', repo: APP_PROJECT, number: 9, url: pullUrl(9, APP_PROJECT), title: 't', ref: '#9' }]
  assert.deepEqual(shown(state, [], { listedPrsOf: a => (a.branch === 'AB-1-fix' ? found : []) }).agents[0].prs, found)
  assert.deepEqual(shown(state, []).agents[0].prs, [])
})

test('the snapshot groups the author and the babysit of one PR', () => {
  const url = pullUrl(9, APP_PROJECT)
  const writer = { id: 'w1', title: 'Fix login', cwd: '/r/app', branch: 'AB-1-fix', since: 1, prompt: 'fix it', monitors: [], state: 'idle', role: 'worker' } as unknown as import('../agents/classify.ts').Agent
  const mon = { key: 'k1', task: 't', description: 'babysit #9', kind: 'pr-babysit', command: `dominus-watch-pr ${url}`, state: 'watching', busy: false, event: null, startedAt: 1, ended: null, history: [] }
  const sitter = { id: 'b1', title: 'monitor #9', cwd: '/r/clone', branch: 'main', since: 2, prompt: `/dominus:pr-babysit ${url}`, monitors: [mon], state: 'idle', role: 'monitor' } as unknown as import('../agents/classify.ts').Agent
  const state = { at: 1, agents: [writer, sitter] } as unknown as import('../agents/tick.ts').AgentdState
  const found = [{ forge: 'gh' as const, host: 'github.com', repo: APP_PROJECT, number: 9, url, title: 'Fix the login', ref: '#9' }]
  const snap = shown(state, [], { listedPrsOf: a => (a.id === 'w1' ? found : []), ticketsOf: () => ({ w1: ['AB-1'] }) })
  assert.deepEqual(snap.families, [
    {
      key: url,
      url,
      forge: 'gh',
      repo: APP_PROJECT,
      ref: '#9',
      title: 'Fix the login',
      state: 'open',
      ticket: 'AB-1',
      agents: [
        { id: 'w1', title: 'Fix login', role: 'worker', part: 'author', isLive: true },
        { id: 'b1', title: 'monitor #9', role: 'monitor', part: 'watcher', isLive: true },
      ],
    },
  ])
  assert.deepEqual(shown(null, []).families, [])
})

test('each proposal names its work: the PR from the agent PR list, the ticket from the branch, and the worktree', () => {
  const agent = { id: 'a1', title: 'AB-80 ticket agent', repo: '/r/dominus', worktree: '/r/dominus/.claude/worktrees/AB-80-names', cwd: '/r/dominus', branch: 'AB-80-names', pane: null, monitors: [], state: 'idle' } as unknown as import('../agents/classify.ts').Agent
  const state = { at: 1, agents: [agent] } as unknown as import('../agents/tick.ts').AgentdState
  const found = [{ forge: 'gh' as const, host: 'github.com', repo: 'o/dominus', number: 42, url: 'https://github.com/o/dominus/pull/42', title: 'Clearer names', ref: '#42' }]
  const push: Proposal = { ...proposal('p', 'push'), claude_session: 'a1', branch: 'AB-80-names', base: 'main', pr: { forge: 'github', repo: 'dominus', ref: '#42', number: 42, url: 'https://github.com/o/dominus/pull/42' } }
  const open: Proposal = { ...proposal('o', 'open'), pr: { forge: 'github', repo: 'dominus', ref: 'AB-81-group', number: '' } }
  const jira: Proposal = { ...proposal('j', 'jira'), claude_session: 'a1', pr: { forge: 'jira', repo: 'AB-80', number: 'AB-80', ref: '' } }
  const snap = shown(state, [push, open, jira], { prsOf: () => found })
  const work = Object.fromEntries(snap.proposals.map(p => [p.id, p.work]))
  assert.deepEqual(work.p, { repo: 'dominus', forge: 'github', mr: { ref: '#42', title: 'Clearer names', url: 'https://github.com/o/dominus/pull/42' }, ticket: 'AB-80', branch: 'AB-80-names', base: 'main', worktree: '/r/dominus/.claude/worktrees/AB-80-names', agent: 'AB-80 ticket agent' })
  assert.deepEqual(work.o, { repo: 'dominus', forge: 'github', mr: null, ticket: 'AB-81', branch: 'AB-81-group', base: '', worktree: '', agent: '' })
  assert.deepEqual([work.j.repo, work.j.mr?.ref, work.j.ticket, work.j.branch], ['dominus', '#42', 'AB-80', 'AB-80-names'])
})

test('an approval is about its PR, ticket, new PR, run or worktree, by the best name there is', () => {
  const about = (kind: string, o: Partial<Proposal>) => summary({ ...proposal('x', kind), ...o }, []).about
  const pr = { forge: 'github', repo: 'dominus', ref: '#42', number: 42, url: 'https://github.com/o/dominus/pull/42' }
  assert.deepEqual(about('push', { pr: { ...pr, title: 'Clearer names' } }), { ref: '#42', title: 'Clearer names' })
  assert.deepEqual(about('push', { pr, branch: 'AB-80-names' }), { ref: '#42', title: 'AB-80-names' })
  assert.deepEqual(about('jira', { pr: { forge: 'jira', repo: 'AB-80', number: 'AB-80', ref: '', title: 'Name approvals' } }), { ref: 'AB-80', title: 'Name approvals' })
  assert.deepEqual(about('jira', { pr: { forge: 'jira', repo: 'AB-80', number: 'AB-80', ref: '' } }), { ref: 'AB-80', title: '' })
  assert.deepEqual(about('open', { pr: { forge: 'github', repo: 'dominus', ref: 'AB-81-group', number: '' }, pr_title: 'Group approvals' }), { ref: '', title: 'Group approvals' })
  assert.deepEqual(about('deploy', { pr: { forge: 'github', repo: 'dominus', ref: 'run #5', number: 5, isPipeline: true } }), { ref: '', title: 'dominus run #5' })
  assert.deepEqual(about('worktree', { pr: { forge: '', repo: 'dominus', ref: 'worktree-retry', number: '' }, subject: 'retry' }), { ref: '', title: 'retry' })
})

test('the live PR title wins over the one saved with the approval', () => {
  const agent = { id: 'a1', title: 'agent', cwd: '/r/dominus', branch: 'AB-80-names', pane: null, monitors: [], state: 'idle' } as unknown as import('../agents/classify.ts').Agent
  const found = [{ forge: 'gh' as const, host: 'github.com', repo: APP_PROJECT, number: 42, url: pullUrl(42, APP_PROJECT), title: 'Renamed since', ref: '#42' }]
  const p: Proposal = { ...proposal('p', 'push'), claude_session: 'a1', pr: { forge: 'github', repo: 'dominus', ref: '#42', number: 42, title: 'Old name' } }
  assert.deepEqual(summary(p, [agent], () => found).about, { ref: '#42', title: 'Renamed since' })
  const [owner] = APP_PROJECT.split('/')
  const elsewhere: Proposal = { ...p, pr: { ...p.pr, host: 'github.com', project: `${owner}/another` } }
  assert.deepEqual(summary(elsewhere, [agent], () => found).about, { ref: '#42', title: 'Old name' }, 'the same number in another repo is another PR')
  const untitled: Proposal = { ...elsewhere, pr: { ...elsewhere.pr, title: '' } }
  assert.deepEqual(summary(untitled, [agent], () => found).about, { ref: '#42', title: '' }, 'never named by the agent’s own branch')
})

test('an approval whose result was written wrong still has a summary', () => {
  const p = JSON.parse('{"id":"x","kind":"reply","status":"pending","result":{"ok":false,"message":{"toString":1},"at":{"toString":1}}}') as Proposal
  assert.deepEqual(summary(p, []).result, { isOk: false, message: '', at: 0 })
})
