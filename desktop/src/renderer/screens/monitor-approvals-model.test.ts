import assert from 'node:assert/strict'
import { test } from 'node:test'

import type { ProposalSummary } from '../api.ts'
import { approvalKey, approvalOfKey, inOrder, isQuick, monitorAt, nextAfter, rowText, waitsOf } from './monitor-approvals-model.ts'
import { type RunWork, type Running, agentKey } from './running-model.ts'

const ask = (id: string, o: Partial<ProposalSummary> = {}) => ({ id, kind: 'reply', status: 'pending', title: id, headline: null, isRunning: false, result: null, ...o }) as ProposalSummary
const row = (key: string, waits: string[], o: Partial<Running> = {}): Running => ({ key, agentId: key, kind: 'pr', group: waits.length ? 'needs' : 'watching', state: 'watching', title: key, target: key, forge: 'gh', startedAt: 1, lastEvent: null, ended: null, waits, ...o })
const alone = (r: Running): RunWork => ({ id: r.key, group: r.group, family: null, kids: [], row: r })
const ids = (list: ReturnType<typeof inOrder>) => list.map(x => x.p.id)

test('approvals follow the list on screen: by group, then by monitor', () => {
  const works = [alone(row('quiet', [])), alone(row('ended', ['old'], { group: 'ended' })), alone(row('a', ['a1', 'a2'])), alone(row('b', ['b1']))]
  const list = inOrder(works, ['needs', 'watching', 'ended'], [ask('b1'), ask('old'), ask('a2'), ask('a1'), ask('unplaced')])
  assert.deepEqual(ids(list), ['a2', 'a1', 'b1', 'old'])
})

test('a PR’s approvals come from its monitors, and an agent with none adds nothing', () => {
  const m = row('m', ['m1'])
  const member = { id: 'x', title: 'x', role: null, part: 'watcher' as const, isLive: true }
  const work = { ...alone(m), family: {} as NonNullable<RunWork['family']>, kids: [{ id: agentKey('w'), member, row: null }, { id: 'm', member, row: m }] }
  assert.deepEqual(ids(inOrder([work], ['needs'], [ask('m1')])), ['m1'])
  assert.deepEqual(waitsOf(m, [ask('m1'), ask('other')]).map(p => p.id), ['m1'])
})

test('a monitor is found by its own key or by an approval it waits on', () => {
  const rows = [row('a', ['1']), row('b', [])]
  assert.equal(monitorAt(rows, 'b')?.key, 'b')
  assert.equal(monitorAt(rows, approvalKey('1'))?.key, 'a')
  assert.equal(monitorAt(rows, approvalKey('2')), undefined)
  assert.equal(monitorAt(rows, undefined), undefined)
})

test('settling one opens the next, then the one before, then its monitor', () => {
  const list = inOrder([alone(row('a', ['1', '2']))], ['needs'], [ask('1'), ask('2')])
  assert.equal(nextAfter(list, '1'), approvalKey('2'))
  assert.equal(nextAfter(list, '2'), approvalKey('1'))
  assert.equal(nextAfter(list.slice(0, 1), '1'), 'a')
  assert.equal(nextAfter(list, 'gone'), undefined)
  assert.equal(nextAfter(list, '1', () => false), 'a', 'its monitor when the rest is being sent')
})

test('only posts and jobs settle from the list; a push, a notice or an unknown kind opens first', () => {
  for (const kind of ['reply', 'comment', 'general', 'jira', 'retry', 'manual', 'deploy']) assert.equal(isQuick({ kind }), true, kind)
  for (const kind of ['push', 'open', 'move', 'worktree', 'notice', 'new-kind']) assert.equal(isQuick({ kind }), false, kind)
})

test('a row says what it does and the text it would post, or why it failed', () => {
  const headline = { subject: 'ENG-1', action: 'Push', detail: '2 commits', ref: '#3' }
  assert.deepEqual(rowText(ask('1', { headline, preview: 'Fixed.' })), { top: 'Push · 2 commits', sub: 'Fixed.', isFailed: false })
  assert.equal(rowText(ask('1', { preview: '**Fixed** in `a.ts`, see [it](https://x.test)' })).sub, 'Fixed in a.ts, see it')
  assert.deepEqual(rowText(ask('1')), { top: '1', sub: 'reply', isFailed: false })
  assert.deepEqual(rowText(ask('1', { kind: 'jira', headline: { ...headline, action: 'Jira comment', detail: '' }, about: { ref: 'ENG-1', title: 'Retry payouts' }, preview: 'Tested.' })), { top: 'ENG-1: Retry payouts', sub: 'Jira comment · Tested.', isFailed: false })
  assert.equal(rowText(ask('1', { isRunning: true })).sub, 'Posting…')
  assert.deepEqual(rowText(ask('1', { status: 'failed', preview: 'Fixed.', result: { isOk: false, message: 'no access', at: 1 } })), { top: '1', sub: 'no access', isFailed: true })
  assert.deepEqual(rowText(ask('1', { status: 'failed', isRunning: true })), { top: '1', sub: 'Posting…', isFailed: false })
})

test('an approval’s key is told from a monitor’s', () => {
  assert.equal(approvalOfKey(approvalKey('1-reply')), '1-reply')
  assert.equal(approvalOfKey('s-1:t1'), null)
  assert.equal(approvalOfKey(undefined), null)
})
