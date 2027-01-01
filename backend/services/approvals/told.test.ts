import assert from 'node:assert/strict'
import { test } from 'node:test'
import { GROUP_PROJECT, mrUrl, PROJECT, pullUrl, REPO_NAME } from '../../../tests/fixtures/names.ts'
import type { SavedHandoff } from '../../server/module.ts'
import { openedPr, retriedJob, settledHandoff } from './told.ts'
import type { Stored } from './types.ts'

const PR = pullUrl(7)
const note = (at: number, text: string, isOpening = false): SavedHandoff => ({ at, session: 's1', isOpening, text })

const handed = (o: Record<string, unknown>): Stored =>
  ({ id: 'p1', kind: 'open', status: 'done', at: 5, session: 's1', title: '', key: 'open', pr: { url: '' }, handoff: 'Retries stay at 7.', result: { url: PR, at: 9 }, ...o }) as unknown as Stored

test('an opened PR is known by the link in its result, a push by its PR', () => {
  assert.deepEqual(settledHandoff(handed({})), { url: PR, handoff: note(9, 'Retries stay at 7.', true) })
  assert.deepEqual(settledHandoff(handed({ kind: 'push', pr: { url: PR }, result: { at: 9 } })), { url: PR, handoff: note(9, 'Retries stay at 7.') })
})

test('nothing is kept of a proposal that did not go out, has no handoff, or is of another kind', () => {
  for (const o of [{ status: 'failed' }, { status: 'rejected' }, { status: 'handed' }, { handoff: undefined }, { kind: 'reply' }, { result: {} }]) assert.equal(settledHandoff(handed(o)), null, JSON.stringify(o))
})

const settled = (more: Record<string, unknown> = {}): Stored => ({
  id: 'p1',
  kind: 'open',
  status: 'done',
  at: 1,
  title: 'Open PR',
  key: 'open',
  session: 's1',
  claude_session: 'writer',
  pr: { key: `${PROJECT}@retry`, url: '', number: '', forge: 'github', repo: REPO_NAME, ref: 'retry' },
  result: { ok: true, url: pullUrl(77) },
  ...more,
})

test('an opened PR is named by the link its result holds and the session that proposed it', () => {
  assert.deepEqual(openedPr(settled()), { forge: 'gh', host: 'github.com', repo: PROJECT, number: 77, url: pullUrl(77), openedBy: 'writer', id: 'p1' })
  assert.deepEqual(openedPr(settled({ result: { ok: true, url: mrUrl(12) } })), { forge: 'gl', host: 'gitlab.com', repo: GROUP_PROJECT, number: 12, url: mrUrl(12), openedBy: 'writer', id: 'p1' })
})

test('anything but an opened PR is none: a push, a failed open, or one with no link', () => {
  for (const more of [{ kind: 'push' }, { status: 'failed' }, { result: { ok: true } }]) assert.equal(openedPr(settled(more)), null)
})

test('a retry that ran names its job, and one that waits, failed or is of another kind names none', () => {
  const retry = (more: Record<string, unknown>) => retriedJob(settled({ kind: 'retry', job: { id: '91' }, ...more }))
  assert.deepEqual([retry({}), retry({ status: 'scheduled' }), retry({ status: 'failed' }), retry({ kind: 'manual' })], [{ id: '91', runId: '' }, null, null, null])
  assert.deepEqual(retry({ job: { id: '91', run_id: 5 } }), { id: '91', runId: '5' })
})
