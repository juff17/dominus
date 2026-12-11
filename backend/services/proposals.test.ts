import assert from 'node:assert/strict'
import { mkdtempSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { test } from 'node:test'
import type { Proposal } from '../agents/proposals.ts'
import { type ProposalWorld, alwaysSetting, proposalServices } from './proposals.ts'

process.env.AGENT_HUB_LOG_DIR ??= mkdtempSync(join(tmpdir(), 'proposals-'))

const push: Proposal = { id: 'p1', kind: 'push', status: 'pending', claude_session: 's1', commits: [{ sha: 'aaa1111' }] }

function world(answer: { ok: boolean; message: string } = { ok: true, message: 'Pushed' }, over: Partial<ProposalWorld> = {}) {
  const calls: unknown[][] = []
  const settled = async (...args: unknown[]) => (calls.push(args), { ...answer, id: String(args[1] ?? '') })
  const w: ProposalWorld = {
    setSetting: () => {},
    engine: {
      approve: (id, a) => settled('approve', id, a),
      reject: id => settled('reject', id),
      dismiss: id => settled('dismiss', id),
    } as ProposalWorld['engine'],
    ...over,
  }
  return { w, calls }
}

test('approve hands the engine the edited text and the commits left out, as you', async () => {
  const { w, calls } = world()
  const r = await proposalServices(w).approve(push, { body: 'Fixed', drop: ['bbb'] })
  assert.deepEqual([r.isOk, r.message], [true, 'Pushed'])
  assert.deepEqual(calls, [['approve', 'p1', { body: 'Fixed', drop: ['bbb'], by: 'user' }]])
})

test('reject and dismiss ask the engine, and its silence reads as done or failed', async () => {
  const { w, calls } = world({ ok: true, message: '' })
  const svc = proposalServices(w)
  assert.equal((await svc.reject(push)).isOk, true)
  assert.equal((await svc.dismiss(push)).isOk, true)
  assert.deepEqual(calls.map(c => c[0]), ['reject', 'dismiss'])
  const failed = await proposalServices(world({ ok: false, message: '' }).w).reject(push)
  assert.equal(failed.isOk, false)
  assert.ok(failed.message)
})

test('approve always saves its setting first; one that couldn’t be saved still approves, and says so', async () => {
  const saved: string[][] = []
  const { w } = world(undefined, { setSetting: (k, v) => void saved.push([k, v]) })
  assert.equal((await proposalServices(w).approve(push, { always: true })).isOk, true)
  assert.deepEqual(saved, [['approvals.push', 'auto']])
  const broken = world(undefined, {
    setSetting: () => {
      throw new Error('disk full')
    },
  })
  const r = await proposalServices(broken.w).approve(push, { always: true })
  assert.equal(r.isOk, true)
  assert.match(r.message, /Pushed · .*disk full/)
  assert.equal(broken.calls.length, 1)
})

test('approve always on a rebase alone turns on its rebase setting; one with new commits turns on pushes', () => {
  assert.deepEqual(alwaysSetting({ ...push, rebase: 'clean', fresh: 0 }), ['approvals.rebase', 'auto'])
  assert.deepEqual(alwaysSetting({ ...push, rebase: 'conflict', fresh: 0 }), ['approvals.rebaseConflict', 'auto'])
  assert.deepEqual(alwaysSetting({ ...push, rebase: 'clean', fresh: 1 }), ['approvals.push', 'auto'])
  assert.deepEqual(alwaysSetting(push), ['approvals.push', 'auto'])
})
