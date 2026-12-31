import assert from 'node:assert/strict'
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { after, test } from 'node:test'

import type { Agent } from '../../agents/classify.ts'
import type { Past } from '../../agents/history.ts'
import type { HostResult, Pr } from '../../clients/forge/prs.ts'
import { type Link, type Links, relinked } from './board.ts'
import { readLinks } from './files.ts'
import { type PrMark, type TrailWorld, endedOf, goneMarks, liveOf, markLinks, pastOf, prView, settleMark } from './trail.ts'

const dir = mkdtempSync(join(tmpdir(), 'trail-'))
after(() => rmSync(dir, { recursive: true, force: true }))

const pr = (number: number, head: string, more: Partial<Pr> = {}): Pr =>
  ({
    forge: 'gh',
    host: 'github.com',
    repo: 'acme/pay',
    number,
    head,
    url: `https://github.com/acme/pay/pull/${number}`,
    title: `PR ${number}`,
    draft: false,
    pipeline: { state: 'passed', job: '', done: 14, total: 14 },
    reviews: { approvedBy: ['dana'], required: 0, changes: false, waiting: false, threads: 0, reviewers: ['dana'] },
    branch: { state: 'behind', behind: 3 },
    ...more,
  }) as Pr

const host = (prs: Pr[], ok = true): HostResult => ({ forge: 'gh', host: 'github.com', me: 'me', at: 1, ms: 1, ok: true, prs, ...(ok ? {} : { ok: false, why: 'failed', err: 'boom' }) }) as HostResult

const past = (o: Partial<Past>): Past => ({ id: 's1', jobId: 'j1', title: 'ENG-412-rate-limit', repo: 'pay', worktree: 'ENG-412', branch: 'ENG-412-rate-limit', ticket: 'ENG-412', cwd: '/w/ENG-412', prompt: '', startedAt: 100, endedAt: 900, how: 'finished', kind: 'agent', role: null, hasFolder: true, ...o })

const mark = (number: number, state: PrMark['state'], at = 1): PrMark => ({ forge: 'gh', host: 'github.com', repo: 'acme/pay', number, url: `https://github.com/acme/pay/pull/${number}`, title: `PR ${number}`, ref: `#${number}`, state, at })

const remotes = (cwd: string) => new Set(cwd.startsWith('/w/') ? ['github.com/acme/pay'] : [])

const world = (o: Partial<TrailWorld> = {}): TrailWorld => ({ live: () => undefined, pasts: [], hosts: [], remotes, now: 5000, ...o })

const link: Link = { name: 'ENG-412-rate-limit', at: 100, jobId: 'j1' }

test('a closed session still finds its ticket a PR, by the branch History kept', () => {
  const out = markLinks({ 'ENG-412': { work: link } }, world({ pasts: [past({})], hosts: [host([pr(318, 'ENG-412-rate-limit'), pr(5, 'other')])] }))
  assert.deepEqual(out?.['ENG-412'].work?.prs, [{ forge: 'gh', host: 'github.com', repo: 'acme/pay', number: 318, url: 'https://github.com/acme/pay/pull/318', title: 'PR 318', ref: '#318', state: 'open', at: 5000 }])
})

test('a live session finds its PR by its own branch, and nothing changes when the mark is already there', () => {
  const agent = { kind: 'bg', jobId: 'j1', title: 'x', cwd: '/w/live', branch: 'live-branch' } as Agent
  const w = world({ live: liveOf([agent]), hosts: [host([pr(7, 'live-branch', { mine: true })])] })
  const once = markLinks({ 'ENG-1': { work: link } }, w)
  assert.equal(once?.['ENG-1'].work?.prs?.[0].ref, '#7')
  assert.equal(markLinks(once ?? {}, w), null)
})

test('a worker on a branch not named for its ticket finds only your PRs, a reviewer finds anyone’s', () => {
  const agent = { kind: 'bg', jobId: 'j1', title: 'x', cwd: '/w/live', branch: 'main' } as Agent
  const w = world({ live: liveOf([agent]), hosts: [host([pr(7, 'main', { mine: false })])] })
  assert.equal(markLinks({ 'ENG-1': { work: link } }, w), null)
  assert.equal(markLinks({ 'ENG-1': { review: link } }, w)?.['ENG-1'].review?.prs?.[0].ref, '#7')
  const named = world({ live: liveOf([{ ...agent, branch: 'sam/eng-1-fix' }]), hosts: [host([pr(8, 'sam/eng-1-fix', { mine: false })])] })
  assert.equal(markLinks({ 'ENG-1': { work: link } }, named)?.['ENG-1'].work?.prs?.[0].ref, '#8')
})

test('no branch, no remotes or no matching PR leaves the links as they are', () => {
  assert.equal(markLinks({ 'ENG-1': { work: link } }, world({ hosts: [host([pr(1, 'ENG-412-rate-limit')])] })), null)
  assert.equal(markLinks({ 'ENG-1': { work: link } }, world({ pasts: [past({ cwd: '/elsewhere' })], hosts: [host([pr(1, 'ENG-412-rate-limit')])] })), null)
})

test('an open PR missing from a poll that worked is gone; one from a poll that failed is not', () => {
  const links: Record<string, Links> = { A: { work: { ...link, prs: [mark(1, 'open'), mark(2, 'open'), mark(3, 'merged')] } } }
  assert.deepEqual(
    goneMarks(links, [host([pr(2, 'b')])]).map(m => m.number),
    [1],
  )
  assert.deepEqual(goneMarks(links, [host([], false)]), [])
})

test('settling a PR marks it on every link that holds it, and settling again changes nothing', () => {
  const links: Record<string, Links> = { A: { work: { ...link, prs: [mark(1, 'open')] } }, B: { review: { ...link, prs: [mark(1, 'open'), mark(2, 'open')] } } }
  const out = settleMark(links, 'https://github.com/acme/pay/pull/1/', 'merged')
  assert.equal(out?.A.work?.prs?.[0].state, 'merged')
  assert.deepEqual(
    out?.B.review?.prs?.map(m => m.state),
    ['merged', 'open'],
  )
  assert.equal(settleMark(out ?? {}, 'https://github.com/acme/pay/pull/1', 'merged'), null)
})

test("an open PR shows the poll's checks, reviews and branch, and its monitors", () => {
  const v = prView({ work: { ...link, prs: [mark(318, 'open')] } }, [host([pr(318, 'b')])], () => [{ key: 'm1', kind: 'pr', state: 'watching' }])
  assert.equal(v?.isLive, true)
  assert.equal(v?.pipeline?.state, 'passed')
  assert.deepEqual(v?.reviews?.approvedBy, ['dana'])
  assert.equal(v?.behind, 3)
  assert.deepEqual(v?.monitors, [{ key: 'm1', kind: 'pr', state: 'watching' }])
})

test('a merged PR shows as merged with no live facts, and the newest PR of all roles wins', () => {
  const v = prView({ work: { ...link, prs: [mark(1, 'open', 1)] }, review: { ...link, prs: [mark(2, 'merged', 9)] } }, [host([pr(1, 'b')])], () => [{ key: 'm', kind: 'pr', state: 'watching' }])
  assert.equal(v?.ref, '#2')
  assert.equal(v?.state, 'merged')
  assert.equal(v?.isLive, false)
  assert.equal(v?.pipeline, null)
  assert.deepEqual(v?.monitors, [])
  assert.equal(prView(undefined, [], () => []), null)
})

test('a role whose agent is gone says how its last session ended; a live role says nothing', () => {
  const agent = { kind: 'bg', jobId: 'j2', title: 'r' } as Agent
  const links: Links = { work: link, review: { name: 'r', at: 1, jobId: 'j2' } }
  const out = endedOf(links, { live: liveOf([agent]), pasts: [past({ how: 'failed', endedAt: 777 })] })
  assert.deepEqual(out.work, { id: 's1', how: 'failed', at: 777, branch: 'ENG-412-rate-limit', hasFolder: true })
  assert.equal(out.review, undefined)
  const never = endedOf({ review: { name: 'never-recorded', at: 1 } }, { live: liveOf([]), pasts: [] })
  assert.deepEqual(never.review, { id: '', how: 'closed', at: 0, branch: '', hasFolder: false })
})

test('a link finds its session by job id, or by name when it started after the link', () => {
  assert.equal(pastOf(link, [past({ jobId: 'other' }), past({ id: 'mine' })])?.id, 'mine')
  const byName: Link = { name: 'ENG-412-rate-limit', at: 100 }
  assert.equal(pastOf(byName, [past({ id: 'old', startedAt: 1 }), past({ id: 'new', startedAt: 120, endedAt: 950 })])?.id, 'new')
})

test('links.json keeps the PR marks, and drops ones it cannot read', () => {
  const file = join(dir, 'links.json')
  writeFileSync(file, JSON.stringify({ 'ENG-1': { work: { ...link, prs: [mark(1, 'merged'), { url: 'x' }] } } }))
  assert.deepEqual(readLinks(file)['ENG-1'].work, { ...link, prs: [mark(1, 'merged')] })
})

test('reopening points the link at the new job and keeps its PRs; a role with no link is left alone', () => {
  const links: Record<string, Links> = { A: { work: { ...link, prs: [mark(1, 'merged')] } } }
  assert.deepEqual(relinked(links, 'A', 'work', 'j9', 42)?.A.work, { ...link, prs: [mark(1, 'merged')], jobId: 'j9', at: 42 })
  assert.equal(relinked(links, 'A', 'review', 'j9', 42), null)
})
