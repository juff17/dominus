import assert from 'node:assert/strict'
import { test } from 'node:test'
import { GROUP_PROJECT, mrUrl, PROJECT, pullUrl, REPO_NAME } from '../../../tests/fixtures/names.ts'
import type { Stored } from '../proposals/types.ts'
import { type AutoPr, openedPr, unlisted } from './opened.ts'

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
  assert.deepEqual(openedPr(settled()), { forge: 'gh', host: 'github.com', repo: PROJECT, number: 77, url: pullUrl(77), openedBy: 'writer' })
  assert.deepEqual(openedPr(settled({ result: { ok: true, url: mrUrl(12) } })), { forge: 'gl', host: 'gitlab.com', repo: GROUP_PROJECT, number: 12, url: mrUrl(12), openedBy: 'writer' })
})

test('anything but an opened PR is none: a push, a failed open, or one with no link', () => {
  for (const more of [{ kind: 'push' }, { status: 'failed' }, { result: { ok: true } }]) assert.equal(openedPr(settled(more)), null)
})

test('an opened PR counts once, and not at all when a list has it already', () => {
  const pr = (number: number, url = pullUrl(number)): AutoPr => ({ forge: 'gh', host: 'github.com', repo: PROJECT, number, url, author: '', mine: true, createdAt: 1 })
  assert.deepEqual(unlisted([pr(77), pr(77), pr(78)], [pr(78, `${pullUrl(78)}/`)]).map(p => p.number), [77])
})
