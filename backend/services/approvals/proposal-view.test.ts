import assert from 'node:assert/strict'
import { test } from 'node:test'
import { PROJECT, REPO_NAME, pullUrl, ticketUrl } from '../../../tests/fixtures/names.ts'
import type { Agent } from '../../agents/classify.ts'
import type { Proposal } from '../../agents/proposals.ts'
import type { AgentPr } from '../../clients/forge/agent-prs.ts'
import { ForgeId } from '../../core/forge.ts'
import type { Context } from '../../server/context.ts'
import { noPrs, proposalLists, summary } from './summary.ts'
import { fullProposal } from './view.ts'

const AGENT = { id: 's-1', title: 'Fix retries', branch: 'agent-branch', worktree: '/w/agent', repo: '/home/me/gizmo/', pane: null } as Agent
const LISTED: AgentPr = { forge: ForgeId.Gh, host: 'github.com', repo: PROJECT, number: 77, url: pullUrl(77), title: 'Listed title', ref: '#77' }
const OTHER: AgentPr = { ...LISTED, number: 5, url: pullUrl(5), title: 'Another', ref: '#5' }
const PR = { forge: 'github', host: 'github.com', project: PROJECT, repo: REPO_NAME, ref: '#77', number: 77, url: pullUrl(77) }
const PIPELINE = { forge: 'github', host: 'github.com', project: PROJECT, repo: REPO_NAME, ref: 'main', number: 900, isPipeline: true }
const JIRA = { forge: 'jira', repo: 'ENG', number: 'ENG-1', title: 'Retry payments', url: ticketUrl('ENG-1') }

const proposal = (more: Partial<Proposal> = {}): Proposal => ({ id: 'p1', kind: 'push', status: 'pending', claude_session: 's-1', ...more })
const seen = (more: Partial<Proposal>, prs: readonly AgentPr[] = [OTHER, LISTED], agents = [AGENT]) => summary(proposal(more), agents, () => [...prs])
const workOf = (...args: Parameters<typeof seen>) => seen(...args).work
const aboutOf = (...args: Parameters<typeof seen>) => seen(...args).about

test('the work of a proposal on a PR is that PR, with the title the forge lists', () => {
  assert.deepEqual(workOf({ pr: PR, branch: 'feat/ENG-42-retry', base: 'main', worktree: '/w/p' }), {
    repo: REPO_NAME, forge: 'github', mr: { ref: '#77', title: 'Listed title', url: pullUrl(77) }, ticket: 'ENG-42', branch: 'feat/ENG-42-retry', base: 'main', worktree: '/w/p', agent: 'Fix retries',
  })
  assert.deepEqual(workOf({ pr: { ...PR, title: 'Saved title' } }, []).mr, { ref: '#77', title: 'Saved title', url: pullUrl(77) })
  assert.deepEqual(workOf({ pr: { forge: 'github', number: 77 } }).mr, { ref: '#77', title: 'Listed title', url: pullUrl(77) })
  assert.deepEqual(workOf({ pr: { forge: 'github', number: 78 } }).mr, { ref: '#78', title: '', url: '' })
  assert.equal(workOf({ pr: { number: 77 } }).forge, 'gh', 'the listed PR’s')
  assert.equal(workOf({ pr: { ...PR, forge: 'gitlab' } }).forge, 'gitlab', 'its own first')
  assert.equal(workOf({ pr: { number: 9 } }).forge, '')
})

test('a PR is the listed one only on the same host and in the same repo, in any case', () => {
  const titleWith = (more: object) => workOf({ pr: { ...PR, ...more } }).mr?.title
  assert.equal(titleWith({ host: 'GitHub.com', project: PROJECT.toUpperCase() }), 'Listed title')
  assert.equal(titleWith({ host: 'git.acme.test' }), '')
  assert.equal(titleWith({ project: 'jd/other' }), '')
  assert.equal(titleWith({ number: '77' }), 'Listed title')
})

test('a proposal with no PR takes its agent’s first PR, branch, worktree and repo', () => {
  assert.deepEqual(workOf({}), { repo: 'gizmo', forge: 'gh', mr: { ref: '#5', title: 'Another', url: pullUrl(5) }, ticket: '', branch: 'agent-branch', base: '', worktree: '/w/agent', agent: 'Fix retries' })
  assert.deepEqual(workOf({}, []), { repo: 'gizmo', forge: '', mr: null, ticket: '', branch: 'agent-branch', base: '', worktree: '/w/agent', agent: 'Fix retries' })
  assert.deepEqual(workOf({}, [LISTED], []), { repo: '', forge: '', mr: null, ticket: '', branch: '', base: '', worktree: '', agent: '' })
  assert.deepEqual(summary(proposal(), [AGENT]).work.mr, null)
  assert.deepEqual(noPrs({ id: '', cwd: '', branch: '' }), [])
})

test('the branch of a PR not open yet is its ref, and never a PR’s number, a pipeline’s ref or a ticket', () => {
  const branchOf = (pr: object, more: Partial<Proposal> = {}) => workOf({ kind: 'open', pr, ...more }, [], []).branch
  assert.equal(branchOf({ repo: REPO_NAME, ref: 'feat' }), 'feat')
  assert.equal(branchOf({ repo: REPO_NAME, ref: 'feat', number: '' }), 'feat')
  assert.equal(branchOf({ repo: REPO_NAME }), '')
  assert.equal(branchOf(PR), '')
  assert.equal(branchOf(PIPELINE), '')
  assert.equal(branchOf({ ...JIRA, ref: 'ENG-1' }), '')
  assert.equal(branchOf({ ref: 'feat' }, { branch: 'own' }), 'own')
})

test('a ticket’s proposal names the ticket, and no forge or repo of its own', () => {
  const jira = seen({ kind: 'jira', pr: JIRA }, [])
  assert.deepEqual([jira.work.repo, jira.work.forge, jira.work.ticket, jira.work.mr], ['gizmo', '', 'ENG-1', null])
  assert.deepEqual(jira.about, { ref: 'ENG-1', title: 'Retry payments' })
  assert.deepEqual(aboutOf({ kind: 'jira', pr: { forge: 'jira' } }, []), { ref: '', title: '' })
  assert.equal(workOf({ kind: 'jira', pr: { forge: 'jira' } }, []).ticket, '')
  assert.equal(workOf({ pr: PR }).ticket, '', 'a PR’s number is no ticket')
})

test('what a proposal is about: a new PR’s title, the PR, the pipeline, or the subject', () => {
  assert.deepEqual(aboutOf({ kind: 'open', pr_title: 'Add retries', branch: 'feat' }), { ref: '', title: 'Add retries' })
  assert.deepEqual(aboutOf({ kind: 'open', branch: 'feat' }), { ref: '', title: 'feat' })
  assert.deepEqual(aboutOf({ pr: PR }), { ref: '#77', title: 'Listed title' })
  assert.deepEqual(aboutOf({ pr: PR, branch: 'feat' }, []), { ref: '#77', title: 'feat' })
  assert.deepEqual(aboutOf({ pr: PR }, []), { ref: '#77', title: '' })
  assert.deepEqual(aboutOf({ kind: 'retry', pr: PIPELINE, job: { pr_number: 77 } }), { ref: '#77', title: 'Listed title' })
  assert.deepEqual(aboutOf({ kind: 'retry', pr: PIPELINE }), { ref: '', title: 'gizmo main' })
  assert.deepEqual(aboutOf({ kind: 'retry', pr: { isPipeline: true, repo: REPO_NAME } }), { ref: '', title: 'gizmo' })
  assert.deepEqual(aboutOf({ kind: 'retry', pr: { isPipeline: true, ref: 'main' } }), { ref: '', title: 'main' })
  assert.deepEqual(aboutOf({ kind: 'worktree', subject: 'old-tree', branch: 'feat' }), { ref: '', title: 'old-tree' })
  assert.deepEqual(aboutOf({ kind: 'worktree', branch: 'feat' }), { ref: '', title: 'feat' })
  assert.deepEqual(aboutOf({ kind: 'notice' }, [], [{ ...AGENT, branch: '' }]), { ref: '', title: 'Fix retries' })
})

test('the preview is the first text there is, on one line and cut', () => {
  const preview = (more: Partial<Proposal>) => seen(more).preview
  assert.equal(preview({ body: ' One\n  two ', briefing: 'no' }), 'One two')
  assert.equal(preview({ body: ' ', briefing: 'Briefing', context: 'no' }), 'Briefing')
  assert.equal(preview({ context: 'Context', job: { reason: 'no' } }), 'Context')
  assert.equal(preview({ job: { reason: 'Flaky' } }), 'Flaky')
  assert.equal(preview({}), '')
  assert.equal(preview({ body: 'x'.repeat(300) }).length, 200)
})

test('a summary holds the proposal’s own facts, or a plain value for each it lacks', () => {
  const { work: _, about: __, ...bare } = seen({ claude_session: 'gone' })
  assert.deepEqual(bare, { id: 'p1', kind: 'push', status: 'pending', at: 0, title: 'push', headline: null, preview: '', agentId: null, isRunning: false, isEditable: false, isOnApprovals: true, canAlways: false, result: null })
  const full = seen({ at: 7, title: 'Push 1', subject: 'ENG-1', action: 'Push', detail: '1 commit', pr: PR, result: { message: 'No', at: 9 } })
  assert.deepEqual([full.at, full.title, full.agentId], [7, 'Push 1', 's-1'])
  assert.deepEqual(full.headline, { subject: 'ENG-1', action: 'Push', detail: '1 commit', ref: '#77' })
  assert.deepEqual(full.result, { isOk: false, message: 'No', at: 9 })
  assert.deepEqual(seen({ subject: 'ENG-1', action: 'Push' }).headline, { subject: 'ENG-1', action: 'Push', detail: '', ref: '' })
  assert.deepEqual([seen({ subject: 'ENG-1' }).headline, seen({ action: 'Push' }).headline], [null, null])
  assert.deepEqual([seen({ kind: 'reply' }).isEditable, seen({ kind: 'reply', status: 'handed' }).isEditable], [true, false])
})

test('the lists sort the newest first and keep what was handed back or waits for its time apart', () => {
  const all = [proposal({ id: 'old', at: 1 }), proposal({ id: 'new', at: 3, status: 'failed' }), proposal({ id: 'handed', status: 'handed' }), proposal({ id: 'later', status: 'scheduled' })]
  const lists = proposalLists(all, [AGENT], noPrs)
  assert.deepEqual([lists.proposals, lists.handed, lists.scheduled].map(l => l.map(p => p.id)), [['new', 'old'], ['handed'], ['later']])
})

const ctx = { agents: () => [AGENT] } as Context
const viewOf = (more: Partial<Proposal>) => {
  const p = proposal(more)
  const { alwaysPlaces: _, ...rest } = fullProposal(p, ctx, noPrs)
  const known = Object.keys(summary(p, [AGENT]))
  return Object.fromEntries(Object.entries(rest).filter(([k]) => !known.includes(k)))
}

test('the whole proposal holds every field as it was saved', () => {
  const comment = { path: 'src/a.ts', line: 3 }
  const saved: Partial<Proposal> = {
    kind: 'open', pr: PR, body: 'Body', body_was: 'Before', briefing: 'Why', thread: { id: 't1' }, comment, context: 'Around', onto: 'abc', job: { id: 4 },
    local: 'fix', branch: 'feat', remote: 'origin', command: 'git push', worktree: '/w/p', lease: 'aaa', head: 'bbb', commits: [{ sha: 'c1' }], removes: [{ sha: 'c2' }], checks: [{ ok: true, name: 'lint' }],
    pr_title: 'Add retries', base: 'main', from: 'ccc', images: ['/i.png'], files: ['/f.log'], is_shown_only: true, skip_images: true, no_shots: 'Nothing looks different',
  }
  const push = { local: 'fix', branch: 'feat', remote: 'origin', command: 'git push', worktree: '/w/p', lease: 'aaa', head: 'bbb', commits: [{ sha: 'c1' }], removes: [{ sha: 'c2' }], checks: [{ ok: true, name: 'lint' }] }
  const url = `${pullUrl(77)}/files#diff-072fc23b941d05af2383888f292b78e406e0e82a4a3f8ee698113dd9bcc79e5fR3`
  assert.deepEqual(viewOf(saved), {
    pr: PR, body: 'Body', bodyWas: 'Before', briefing: 'Why', thread: { id: 't1' }, comment: { ...comment, url }, context: 'Around', push, open: { title: 'Add retries', base: 'main', from: 'ccc' },
    job: { id: 4 }, notice: null, onto: 'abc', images: ['/i.png'], files: ['/f.log'], isShownOnly: true, isSkippingImages: true, noShots: 'Nothing looks different',
  })
  const { id, title, agentId } = fullProposal(proposal({ title: 'Open it' }), ctx, noPrs)
  assert.deepEqual([id, title, agentId], ['p1', 'Open it', 's-1'], 'the summary is in it')
  const { push: pushed, open } = viewOf({ ...saved, kind: 'push' })
  assert.deepEqual([pushed, open], [push, null])
})

test('what a proposal lacks is null or empty, and a part of another kind is left out', () => {
  const none = { pr: null, body: null, bodyWas: null, briefing: null, thread: null, comment: null, context: null, push: null, open: null, job: null, notice: null, onto: null, images: [], files: [], isShownOnly: false, isSkippingImages: false, noShots: null }
  assert.deepEqual(viewOf({ kind: 'retry' }), none)
  assert.deepEqual(viewOf({ kind: 'notice' }), { ...none, notice: { category: '', cause: '', fix: '' } })
  assert.deepEqual(viewOf({ kind: 'notice', category: 'infra', cause: 'Disk', fix: 'Clean' }).notice, { category: 'infra', cause: 'Disk', fix: 'Clean' })
  const push = { local: '', branch: '', remote: '', command: '', worktree: '', lease: '', head: '', commits: [], removes: [], checks: [] }
  assert.deepEqual(viewOf({ kind: 'open' }), { ...none, push, open: { title: '', base: '', from: '' } })
})
