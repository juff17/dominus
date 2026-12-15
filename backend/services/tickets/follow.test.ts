import assert from 'node:assert/strict'
import { test } from 'node:test'

import type { Past } from '../../agents/history.ts'
import type { HostResult, Pr } from '../monitors/forge.ts'
import type { Links } from './board.ts'
import { ASK_AGAIN_MS, followPrs } from './follow.ts'

const pr = { forge: 'gh', host: 'github.com', repo: 'acme/pay', number: 318, head: 'ENG-412-x', url: 'https://github.com/acme/pay/pull/318', title: 'Rate limit' } as Pr
const host = (prs: Pr[]): HostResult => ({ forge: 'gh', host: 'github.com', me: 'me', at: 1, ms: 1, ok: true, prs }) as HostResult
const past = { id: 's1', jobId: 'j1', title: 'ENG-412-x', branch: 'ENG-412-x', cwd: '/w/ENG-412', startedAt: 1, endedAt: 2, how: 'closed', hasFolder: true } as Past

function setup(answer: () => Promise<unknown>) {
  const s = { links: { 'ENG-412': { work: { name: 'ENG-412-x', at: 1, jobId: 'j1' } } } as Record<string, Links>, hosts: [host([pr])], now: 1000, calls: [] as string[], logs: [] as string[] }
  const f = followPrs({
    links: () => s.links,
    setLinks: l => {
      s.links = l
    },
    trail: () => ({ live: () => undefined, pasts: [past], hosts: s.hosts, remotes: () => new Set(['github.com/acme/pay']), now: s.now }),
    call: async (_forge, _host, path) => {
      s.calls.push(path)
      return answer()
    },
    log: { debug: () => {}, info: m => void s.logs.push(m), warn: m => void s.logs.push(m) },
    now: () => s.now,
  })
  return { s, f }
}

test('a PR that leaves the poll is asked about once, then stays merged without asking again', async () => {
  const { s, f } = setup(async () => ({ merged: true, state: 'closed' }))
  assert.equal(await f.step(), true)
  assert.equal(s.links['ENG-412'].work?.prs?.[0].state, 'open')
  s.hosts = [host([])]
  assert.equal(await f.step(), true)
  assert.deepEqual(s.calls, ['repos/acme/pay/pulls/318'])
  assert.equal(s.links['ENG-412'].work?.prs?.[0].state, 'merged')
  s.now += ASK_AGAIN_MS * 2
  assert.equal(await f.step(), false)
  assert.equal(s.calls.length, 1)
})

test('a PR still open on the forge is asked about again only after a while', async () => {
  const { s, f } = setup(async () => ({ state: 'open' }))
  await f.step()
  s.hosts = [host([])]
  await f.step()
  await f.step()
  assert.equal(s.calls.length, 1)
  s.now += ASK_AGAIN_MS + 1
  await f.step()
  assert.equal(s.calls.length, 2)
  assert.equal(s.links['ENG-412'].work?.prs?.[0].state, 'open')
})

test('a failed state read keeps the PR open and logs a warning', async () => {
  const { s, f } = setup(async () => {
    throw new Error('offline')
  })
  await f.step()
  s.hosts = [host([])]
  assert.equal(await f.step(), false)
  assert.equal(s.links['ENG-412'].work?.prs?.[0].state, 'open')
  assert.deepEqual(s.logs, ['ticket pr state not read'])
})
