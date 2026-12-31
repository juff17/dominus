import assert from 'node:assert/strict'
import { mkdtempSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { test } from 'node:test'
import type { Proposal } from '../../agents/proposals.ts'
import type { Rule } from '../../settings/automations.ts'
import { aRule, rulesWith } from '../../settings/rule-fixtures.test.ts'
import { type ProposalWorld, alwaysRules, canAlways, proposalServices } from './decisions.ts'
import { PROJECT } from '../../../tests/fixtures/names.ts'

process.env.AGENT_HUB_LOG_DIR ??= mkdtempSync(join(tmpdir(), 'proposals-'))

const push: Proposal = { id: 'p1', kind: 'push', status: 'pending', claude_session: 's1', commits: [{ sha: 'aaa1111' }], pr: { forge: 'github', host: 'github.com', project: PROJECT }, pushes_to: 'github.com/jd/gizmo' }

function world(answer: { ok: boolean; message: string } = { ok: true, message: 'Pushed' }, over: Partial<ProposalWorld> = {}) {
  const calls: unknown[][] = []
  const settled = async (...args: unknown[]) => (calls.push(args), { ...answer, id: String(args[1] ?? '') })
  const w: ProposalWorld = {
    rules: () => rulesWith(),
    saveRules: () => {},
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
  const r = await proposalServices(w).approve(push, { body: 'Fixed', drop: ['bbb'], skipImages: true })
  assert.deepEqual([r.isOk, r.message], [true, 'Pushed'])
  assert.deepEqual(calls, [['approve', 'p1', { body: 'Fixed', skipImages: true, drop: ['bbb'], by: 'user' }]])
})

test('reject and dismiss ask the engine, and its silence reads as done or failed', async () => {
  const { w, calls } = world({ ok: true, message: '' })
  const svc = proposalServices(w)
  const said = (r: { isOk: boolean; message: string }) => [r.isOk, r.message]
  assert.deepEqual(said(await svc.reject(push)), [true, 'Done'])
  assert.deepEqual(said(await svc.dismiss(push)), [true, 'Done'])
  assert.deepEqual(calls.map(c => c[0]), ['reject', 'dismiss'])
  const failed = proposalServices(world({ ok: false, message: '' }).w)
  assert.deepEqual(said(await failed.reject(push)), [false, 'Failed'])
  assert.deepEqual(said(await failed.dismiss(push)), [false, 'Failed'])
})

test('approve always saves its setting first; one that couldn’t be saved still approves, and says so', async () => {
  const saved: (readonly Rule[])[] = []
  const { w, calls } = world(undefined, { saveRules: r => (assert.deepEqual(calls, [], 'saved before the engine is asked'), void saved.push(r)) })
  const both = await proposalServices(w).approve(push, { always: true })
  assert.deepEqual([both.isOk, both.message, calls.length], [true, 'Pushed', 1])
  assert.deepEqual(saved, [rulesWith({ 'github-byhand-rest-push': { gate: 'auto' } })])
  const broken = world(undefined, {
    saveRules: () => {
      throw new Error('disk full')
    },
  })
  const r = await proposalServices(broken.w).approve(push, { always: true })
  assert.equal(r.isOk, true)
  assert.match(r.message, /Pushed · .*disk full/)
  assert.equal(broken.calls.length, 1)
})

const always = (p: Partial<Proposal>, rules = rulesWith()): string[] => alwaysRules({ ...push, ...p }, rules).map(r => r.id)

test('approve always changes the rules that decided, and no other', () => {
  assert.deepEqual(always({}), ['github-byhand-rest-push'])
  assert.deepEqual(always({ rebase: 'clean', fresh: 0 }), ['github-behind-clean-rebase'])
  assert.deepEqual(always({ rebase: 'conflict', fresh: 0 }), ['github-behind-conflict-rebase'])
  assert.deepEqual(always({ rebase: 'clean', fresh: 1, isWatched: true, reason: 'ci' }), ['github-behind-clean-rebase', 'github-fails-monitored-fix'])
  assert.deepEqual(always({ kind: 'jira', pr: { forge: 'jira' } }), ['jira-comment-rest-post'])
  const named = rulesWith({}, [aRule('github', 'comment', '@alice', 'fix')])
  assert.deepEqual(always({ isWatched: true, reason: 'review', authors: ['alice'] }, named), ['github-comment-@alice-fix'])
  assert.deepEqual(always({ kind: 'reply', thread: { author: 'zoe' }, pr: { forge: 'gitlab' } }), ['gitlab-answer-rest-reply'])
})

test('a review push that names no comments has no Always once people have rules of their own', () => {
  const p = { isWatched: true, reason: 'review' }
  assert.deepEqual(always(p), ['github-comment-rest-fix'])
  assert.deepEqual(always(p, rulesWith({}, [aRule('github', 'comment', '@alice', 'askFirst')])), [])
})

test('what no rule can loosen has no Always', () => {
  for (const kind of ['deploy', 'comment', 'notice']) assert.equal(canAlways({ ...push, kind }, rulesWith()), false, kind)
  assert.equal(canAlways({ ...push, rebase: 'clean', fresh: 0 }, rulesWith({ 'github-behind-clean-rebase': { isOn: false } })), false)
  assert.equal(canAlways({ ...push, status: 'failed' }, rulesWith()), false)
  assert.equal(canAlways(push, rulesWith()), true)
})
