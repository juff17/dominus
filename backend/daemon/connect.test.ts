import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { existsSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { after, before, test } from 'node:test'
import type { Agent } from '../agents/classify.ts'
import { type DaemonBox, daemonBox } from '../../tests/daemon-box.ts'
import { CLONE_URL, pullUrl } from '../../tests/fixtures/names.ts'

const DEMO = 'jd/dot-demo'
const SYNC = 's-perm'
const REVIEW = 's-work'

let d: DaemonBox
let agents: Agent[]

const agent = (id: string): Agent => {
  const a = agents.find(x => x.id === id)
  assert.ok(a, `the world has no agent ${id}`)
  return a
}
const statusOf = async (id: string) => ((await d.ask('GET', `/v1/proposals/${id}`)).json as { status: string }).status

before(async () => {
  d = await daemonBox({
    rules: { 'github-ends-unsaved-remove': { isOn: true } },
    prepare: w => {
      const state = (path: string, content: unknown) => w.box.write(join(w.box.state, path), content)
      state('agent-hub/tickets/links.json', { 'ENG-1': { work: { name: 'sync', at: 1, jobId: 'job-perm' } }, 'ENG-2': { work: { name: 'lost-worktree', at: 1, jobId: 'job-lost' } } })
      state('agent-hub/monitors/session-links.json', { v: 1, sessions: { [SYNC]: { at: 1, prs: [], tickets: ['ENG-7'], monitors: [] } } })
      state('agent-hub/approval-history.json', { v: 1, approvals: [{ id: '1-open', kind: 'open', outcome: 'done', by: 'user', settledAt: Date.now(), url: pullUrl(44, DEMO), agentId: 's-gone', work: { agent: 'Tidy up', ticket: 'ENG-8' } }] })
      state('dominus/approvals/2001-jira.json', { id: '2001-jira', kind: 'jira', status: 'pending', at: 1, title: 'Comment', claude_session: SYNC, pr: { forge: 'jira', repo: 'ENG-1', number: 'ENG-1', ref: '' } })
    },
  })
  agents = await d.look()
  await d.ask('POST', '/v1/prs/refresh?wait=true')
})
after(async () => {
  await d?.w.close()
})

test('the snapshot puts each agent with its PRs, tickets and approvals, and each PR with who opened, wrote and reviews it', () => {
  const sync = { ...agent(SYNC), cwd: join(d.w.env.HOME, 'projects', 'gizmo-clone'), branch: 'jd/sync-retry' }
  const review = { ...agent(REVIEW), prompt: `/dominus:review ${pullUrl(44, DEMO)}` }
  d.show([sync, review])
  const s = d.hub.snapshot()
  const shown = s.agents.find(a => a.id === SYNC)
  assert.deepEqual(shown?.prs, [{ forge: 'gh', host: 'github.com', repo: 'jd/gizmo', number: 77, url: pullUrl(77), title: 'Retry the sync job', ref: '#77' }])
  assert.deepEqual(shown?.tickets, ['ENG-1', 'ENG-7'], 'one linked on the board, one kept from before')
  assert.deepEqual(s.proposals.find(p => p.id === '2001-jira')?.work.mr, { ref: '#77', title: 'Retry the sync job', url: pullUrl(77) })
  assert.deepEqual(
    s.families.map(f => [f.url, f.title, f.state, f.ticket, f.agents.map(a => [a.id, a.part, a.isLive])]),
    [
      [pullUrl(44, DEMO), 'Tidy the install script', 'open', 'ENG-8', [['s-gone', 'author', false], [REVIEW, 'reviewer', true]]],
      [pullUrl(77), 'Retry the sync job', 'open', '', [[SYNC, 'author', true]]],
    ],
  )
})

test('a closed agent’s worktree with unsaved work is only removed once you approve it, and never while another agent is in it', async () => {
  const repo = join(d.w.root, 'projects', 'gizmo')
  const tree = join(repo, '.claude', 'worktrees', 'ENG-9-limit')
  execFileSync('git', ['-C', repo, 'remote', 'set-url', 'origin', CLONE_URL])
  execFileSync('git', ['-C', repo, 'worktree', 'add', '-q', '-b', 'ENG-9-limit', tree, 'HEAD'])
  writeFileSync(join(tree, 'unsaved.txt'), 'not committed\n')
  const writer = { ...agent('s-done'), cwd: tree }
  const other = { ...agent(REVIEW), title: 'Second writer', cwd: join(tree, 'src') }
  d.show([writer])
  const closed = await d.ask('POST', '/v1/agents/s-done/close')
  assert.equal(closed.status, 200)
  const asked = d.hub.snapshot().proposals.find(p => p.kind === 'worktree')
  assert.ok(asked, `nothing asks to remove it: ${JSON.stringify(closed.json)}`)
  const approve = async () => (await d.ask('POST', `/v1/proposals/${asked.id}/approve?wait=true`)).json as { isOk: boolean; message: string }

  d.show([other])
  const refused = await approve()
  assert.equal(refused.isOk, false)
  assert.match(refused.message, /Second writer/)
  assert.ok(existsSync(join(tree, 'unsaved.txt')), 'the folder an agent works in is gone')
  assert.equal(await statusOf(asked.id), 'failed')

  d.show([])
  const done = await approve()
  assert.deepEqual([done.isOk, existsSync(tree)], [true, false], done.message)
})

test('a ticket’s past agent isn’t reopened in a folder that is gone', async () => {
  d.show([])
  assert.equal((await d.ask('POST', '/v1/tickets/refresh?wait=true')).status, 200)
  const p = await d.refusal('POST', '/v1/tickets/ENG-2/agents/work/reopen')
  assert.deepEqual([p.status, p.type], [409, 'folder-gone'])
  assert.match(p.message, /AB-62-lost/)
})
