import assert from 'node:assert/strict'
import { existsSync, mkdtempSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { test } from 'node:test'

import type { ApprovalResult, Proposal } from '../agents/proposals.ts'
import { type ProposalWorld, proposalServices } from './proposals.ts'

process.env.AGENT_HUB_LOG_DIR ??= mkdtempSync(join(tmpdir(), 'proposals-'))

// Its approval.py stands for one on disk: this file is.
const push: Proposal = { id: 'p1', kind: 'push', status: 'pending', worktree: '/gone', claude_session: 's1', commits: [{ sha: 'aaa1111' }], script: import.meta.filename }

function world(over: Partial<ProposalWorld> = {}) {
  const calls: string[][] = []
  const w: ProposalWorld = {
    runApproval: async (_, args) => (calls.push(args), { ok: true, message: 'Pushed' }),
    // This test's scripts are trusted while they're there.
    trusted: script => existsSync(script),
    remove: async p => (calls.push(['removed', p.id]), { ok: true, message: '' }),
    setSetting: () => {},
    ...over,
  }
  return { w, calls }
}

test('reject and dismiss ask approval.py, and its silence reads as done or failed', async () => {
  const { w, calls } = world({ runApproval: async (_, args) => (calls.push(args), { ok: args[0] === 'reject', message: '' }) })
  const svc = proposalServices(w)
  assert.deepEqual(await svc.reject(push), { isOk: true, tone: 'ok', message: 'Done' })
  assert.deepEqual(await svc.dismiss(push), { isOk: false, tone: 'bad', message: 'Failed' })
  assert.deepEqual(calls, [
    ['reject', 'p1'],
    ['dismiss', 'p1'],
  ])
})

test('approve always that couldn’t be saved still approves, and says so with the result', async () => {
  const { w, calls } = world({
    setSetting: () => {
      throw new Error('disk full')
    },
  })
  const r = await proposalServices(w).approve(push, { always: true, drop: ['bbb'] })
  assert.deepEqual(calls, [['approve', 'p1', '--drop', 'bbb']])
  assert.deepEqual(r, { isOk: true, tone: 'bad', message: "Pushed · Couldn't save the setting: disk full" })
})

test('an edited reply’s file goes once approval.py is done, even when it throws', async () => {
  let file = ''
  const { w } = world({
    runApproval: async (_, args): Promise<ApprovalResult> => {
      file = args[args.indexOf('--body-file') + 1]
      assert.equal(existsSync(file), true)
      throw new Error('spawn python3 ENOENT')
    },
  })
  const r = await proposalServices(w).approve(push, { body: 'Fixed' })
  assert.equal(existsSync(file), false)
  assert.deepEqual([r.isOk, r.tone], [false, 'bad'])
  assert.match(r.message, /ENOENT/)
})

test('a reply that can’t be written is not approved unedited', async () => {
  const { w, calls } = world()
  const was = process.env.TMPDIR
  process.env.TMPDIR = '/nonexistent/approvals-test'
  let r: Awaited<ReturnType<ReturnType<typeof proposalServices>['approve']>>
  try {
    r = await proposalServices(w).approve(push, { body: 'Fixed' })
  } finally {
    process.env.TMPDIR = was
  }
  assert.deepEqual(calls, [])
  assert.equal(r.tone, 'bad')
  assert.match(r.message, /Couldn't write the reply/)
})

test('one whose approval.py is gone is removed by its file, turned down or dismissed, never left stuck', async () => {
  const { w, calls } = world()
  const svc = proposalServices(w)
  const orphan = { ...push, script: '/gone/worktree/skills/pr-babysit/scripts/approval.py' }
  assert.equal((await svc.reject(orphan)).isOk, true)
  assert.equal((await svc.dismiss(orphan)).isOk, true)
  assert.deepEqual(calls, [
    ['removed', 'p1'],
    ['removed', 'p1'],
  ])
})
