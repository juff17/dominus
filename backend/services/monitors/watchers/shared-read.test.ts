import assert from 'node:assert/strict'
import { test } from 'node:test'

import type { HostResult, Pr } from '../../../clients/forge/prs.ts'
import { sharedMark } from './shared-read.ts'
import { PROJECT } from '../../../../tests/fixtures/names.ts'

const V = { 'monitors.githubPoll': 60, 'monitors.gitlabPoll': 120 }
const NOW = 1_000_000_000
const pr = (o: Partial<Pr> = {}): Pr => ({ forge: 'gh', host: 'github.com', repo: 'JD/Gizmo', number: 91, url: 'https://github.com/JD/Gizmo/pull/91', mark: 'm1', ...o }) as Pr
const host = (o: Record<string, unknown> = {}): HostResult => ({ forge: 'gh', host: 'GitHub.com', me: 'me', at: NOW - 30_000, ms: 900, prs: [pr()], ok: true, ...o }) as HostResult
const where = { forge: 'gh' as const, host: 'github.com', project: PROJECT, n: 91 }

test('the mark of a fresh read, host and repo matched in any case', () => {
  assert.deepEqual(sharedMark([host()], where, V, NOW), { mark: 'm1' })
})

test('no mark: a host not read, a read failed or too old, a PR not in it, or a PR read in part', () => {
  assert.deepEqual(sharedMark([host({ forge: 'gl' })], where, V, NOW), { why: 'off' })
  assert.deepEqual(sharedMark([], where, V, NOW), { why: 'off' })
  assert.deepEqual(sharedMark([host({ ok: false, why: 'failed', err: 'down' })], where, V, NOW), { why: 'stale' })
  assert.deepEqual(sharedMark([host({ at: NOW - 180_000 })], where, V, NOW), { mark: 'm1' })
  assert.deepEqual(sharedMark([host({ at: NOW - 180_001 })], where, V, NOW), { why: 'stale' })
  assert.deepEqual(sharedMark([host({ prs: [pr({ number: 92 })] })], where, V, NOW), { why: 'absent' })
  assert.deepEqual(sharedMark([host({ prs: [pr({ mark: '' })] })], where, V, NOW), { why: 'unread' })
  assert.deepEqual(sharedMark([host({ prs: [pr({ mark: undefined })] })], where, V, NOW), { why: 'unread' })
})
