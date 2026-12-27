import assert from 'node:assert/strict'
import { mkdtempSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { test } from 'node:test'
import { REPO_NAME } from '../../../tests/fixtures/names.ts'

process.env.AGENT_HUB_LOG_DIR ??= mkdtempSync(join(tmpdir(), 'headline-'))

const { pushHeadline, subjectOf, ticketIn, titleOf } = await import('./headline.ts')

test('the subject: the ticket key in the branch, else the branch, else the PR', () => {
  assert.equal(ticketIn('AB-39-dominus-start-a-read-only'), 'AB-39')
  assert.equal(ticketIn('jd/ENG-412_retry'), 'ENG-412')
  assert.equal(ticketIn('feature/PAY2-7'), 'PAY2-7')
  assert.equal(ticketIn('ab-39-lower'), '')
  assert.equal(ticketIn('release-2026'), '')
  assert.equal(ticketIn('fixAB-39'), '')
  assert.equal(subjectOf('AB-39-x', { repo: REPO_NAME, ref: '#3' }), 'AB-39')
  assert.equal(subjectOf('jd/sync-retry', { repo: REPO_NAME, ref: '#3' }), 'jd/sync-retry')
  assert.equal(subjectOf('', { repo: REPO_NAME, ref: '!128' }), 'gizmo MR!128')
  assert.equal(subjectOf('', { repo: REPO_NAME, ref: '#128' }), 'gizmo PR!128')
  assert.equal(subjectOf('', { repo: REPO_NAME, ref: 'run #5' }), 'gizmo run #5')
})

test('the title is the subject, the action and the detail when there is one', () => {
  assert.equal(titleOf({ subject: 'AB-39', action: 'Reply', detail: '@alex on a.ts:3' }), 'AB-39 · Reply: @alex on a.ts:3')
  assert.equal(titleOf({ subject: 'ENG-412', action: 'Jira comment', detail: '' }), 'ENG-412 · Jira comment')
})

test('a push: its reason alone, a rebase from the base’s new commits, both when a rebase brings new commits', () => {
  const at = { subject: 'AB-39', n: 2, onto: 'main' }
  const h = (reason: 'ci' | 'review' | 'work', base: number, fresh: number, onto = 'main') => {
    const x = pushHeadline({ ...at, reason, base, fresh, onto })
    return `${x.action}: ${x.detail}`
  }
  assert.equal(h('work', 0, 0), 'Push: 2 commits')
  assert.equal(h('ci', 0, 0), 'Fix CI: 2 commits')
  assert.equal(h('review', 0, 0), 'Address review: 2 commits')
  assert.equal(h('ci', 3, 0), 'Rebase: onto main (+3), 2 commits')
  assert.equal(h('work', 3, 1), 'Rebase + push: 1 new commit, onto main (+3)')
  assert.equal(h('ci', 1, 2), 'Rebase + fix CI: 2 new commits, onto main (+1)')
  assert.equal(h('review', 3, 1, ''), 'Rebase + address review: 1 new commit, onto its base (+3)')
})
