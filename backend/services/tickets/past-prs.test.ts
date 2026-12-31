import assert from 'node:assert/strict'
import { test } from 'node:test'

import type { Agent } from '../../agents/classify.ts'
import type { Past } from '../../agents/history.ts'
import type { HostResult } from '../../clients/forge/prs.ts'
import { APP_PROJECT, LOGIN, pullUrl } from '../../../tests/fixtures/names.ts'
import type { Links } from './board.ts'
import { branchPath, marksIn, unmatched, withMarks } from './past-prs.ts'
import { type PrMark, type TrailWorld, liveOf } from './trail.ts'

const gitlab = { forge: 'gl', host: 'git.acme.io', ok: true, prs: [] } as unknown as HostResult
const past = { id: 's1', jobId: 'j1', title: 'x', branch: 'ENG-1-x', cwd: '/w/x', startedAt: 1, endedAt: 2 } as Past
const links: Record<string, Links> = { 'ENG-1': { work: { name: 'x', at: 1, jobId: 'j1' } } }
const world = (o: Partial<TrailWorld> = {}): TrailWorld => ({ live: () => undefined, pasts: [past], hosts: [gitlab], remotes: () => new Set(['git.acme.io/grp/sub/api', 'elsewhere.io/a/b']), now: 1, ...o })
const place = { forge: 'gl', host: 'git.acme.io', repo: 'grp/sub/api' } as const
const mr = { iid: 9, web_url: 'https://git.acme.io/grp/sub/API/-/merge_requests/9', title: 'T', state: 'merged', created_at: '2026-12-14T10:00:00Z', source_branch: 'ENG-1-x' }

test('a closed session with no PR is unmatched, on the remotes whose host the hub reads', () => {
  assert.deepEqual(unmatched(links, ['ENG-1'], world()), [{ id: 's1 2', key: 'ENG-1', role: 'work', jobId: 'j1', branch: 'ENG-1-x', places: [place] }])
})

test('a live session, a ticket that has a PR and a host that failed are left alone', () => {
  const agent = { kind: 'bg', jobId: 'j1', title: 'x' } as Agent
  assert.deepEqual(unmatched(links, ['ENG-1'], world({ live: liveOf([agent]) })), [])
  const marked = { 'ENG-1': { ...links['ENG-1'], review: { name: 'r', at: 1, prs: [{} as PrMark] } } }
  assert.deepEqual(unmatched(marked, ['ENG-1'], world()), [])
  assert.deepEqual(unmatched(links, ['ENG-1'], world({ hosts: [{ ...gitlab, ok: false } as HostResult] })), [])
})

test('a GitLab PR is looked up by source branch and read with its state and repo', () => {
  assert.equal(branchPath(place, 'feat/x'), 'projects/grp%2Fsub%2Fapi/merge_requests?scope=created_by_me&state=all&source_branch=feat%2Fx')
  assert.deepEqual(marksIn(place, 'ENG-1-x', [mr, { ...mr, iid: 10, source_branch: 'other' }], 5), [
    { forge: 'gl', host: 'git.acme.io', repo: 'grp/sub/API', number: 9, url: mr.web_url, title: 'T', ref: '!9', state: 'merged', at: Date.parse(mr.created_at) },
  ])
})

test('a closed worker on a branch not named for its ticket gets only your PRs', () => {
  const github = { forge: 'gh', host: 'github.com', me: LOGIN, ok: true, prs: [] } as unknown as HostResult
  const w = world({ pasts: [{ ...past, branch: 'main' }], hosts: [github], remotes: () => new Set([`github.com/${APP_PROJECT}`]) })
  const [u] = unmatched(links, ['ENG-1'], w)
  const by = (number: number, login: string) => ({ number, html_url: pullUrl(number, APP_PROJECT), title: 'T', state: 'closed', created_at: '2026-12-14T10:00:00Z', head: { ref: 'main' }, user: { login } })
  assert.deepEqual(marksIn(u.places[0], u.branch, [by(1, 'sam'), by(2, LOGIN)], 5).map(m => m.number), [2])
})

test('marks go on the link they were looked up for, not on one restarted meanwhile', () => {
  const marks = marksIn(place, 'ENG-1-x', [mr], 5)
  const u = { key: 'ENG-1', role: 'work', jobId: 'j1' } as const
  const out = withMarks(links, u, marks)
  assert.deepEqual(out?.['ENG-1'].work?.prs, marks)
  assert.equal(withMarks(out ?? {}, u, marks), null)
  assert.equal(withMarks({ 'ENG-1': { work: { name: 'x', at: 9, jobId: 'j2' } } }, u, marks), null)
})
