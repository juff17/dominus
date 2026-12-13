import assert from 'node:assert/strict'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { after, test } from 'node:test'

import type { Proposal } from '../agents/proposals.ts'

const TMP = mkdtempSync(join(tmpdir(), 'snapshot-test-'))
after(() => rmSync(TMP, { recursive: true, force: true }))
process.env.XDG_RUNTIME_DIR = TMP
process.env.XDG_STATE_HOME = TMP
process.env.AGENT_HUB_SETTINGS = join(TMP, 'settings.json')
const { buildSnapshot, staleness } = await import('./snapshot.ts')
const { onApprovals } = await import('../agents/proposals.ts')

const proposal = (id: string, kind: string, status: Proposal['status'] = 'pending'): Proposal => ({ id, kind, status, title: id, at: 1 })

test('manual jobs and deployments wait on Monitors only; retries, pushes and notices stay in Approvals', () => {
  const ps = [proposal('m', 'manual'), proposal('d', 'deploy'), proposal('r', 'retry'), proposal('p', 'push'), proposal('n', 'notice'), proposal('h', 'retry', 'handed')]
  assert.deepEqual(
    ps.filter(onApprovals).map(p => p.id),
    ['r', 'p', 'n'],
  )
  const snap = buildSnapshot(null, () => ps, 0)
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

test("the rows are stale once the watch's last step is a few ticks old", () => {
  assert.equal(staleness(95_000, 100_000), '')
  assert.equal(staleness(95_000, 130_000), 'dominusd last looked 35s ago')
})

test("each agent carries the PRs its prsOf finds, and none without one", () => {
  const agent = { id: 'a1', cwd: '/r/app', branch: 'TB-1-fix', monitors: [], state: 'idle' } as unknown as import('../agents/classify.ts').Agent
  const state = { at: 1, agents: [agent] } as unknown as import('../agents/tick.ts').AgentdState
  const found = [{ forge: 'gh' as const, host: 'github.com', repo: 'jl/app', number: 9, url: 'https://github.com/jl/app/pull/9', title: 't', ref: '#9' }]
  assert.deepEqual(buildSnapshot(state, () => [], 0, undefined, a => (a.branch === 'TB-1-fix' ? found : [])).agents[0].prs, found)
  assert.deepEqual(buildSnapshot(state, () => [], 0).agents[0].prs, [])
})
