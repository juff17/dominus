import assert from 'node:assert/strict'
import { test } from 'node:test'

import type { Past } from '../../agents/history.ts'
import type { HostResult, Pr } from '../../clients/forge/prs.ts'
import type { Links } from './board.ts'
import { ASK_AGAIN_MS, followPrs } from './follow.ts'

const pr = { forge: 'gh', host: 'github.com', repo: 'acme/pay', number: 318, head: 'ENG-412-x', url: 'https://github.com/acme/pay/pull/318', title: 'Rate limit' } as Pr
const host = (prs: Pr[]): HostResult => ({ forge: 'gh', host: 'github.com', me: 'me', at: 1, ms: 1, ok: true, prs }) as HostResult
const past = { id: 's1', jobId: 'j1', title: 'ENG-412-x', branch: 'ENG-412-x', cwd: '/w/ENG-412', startedAt: 1, endedAt: 2, how: 'closed', hasFolder: true } as Past

function setup(answer: () => Promise<unknown>) {
  const s = { links: { 'ENG-412': { work: { name: 'ENG-412-x', at: 1, jobId: 'j1' } } } as Record<string, Links>, tickets: [] as string[], hosts: [host([pr])], now: 1000, calls: [] as string[], logs: [] as string[] }
  const f = followPrs({
    links: () => s.links,
    tickets: () => s.tickets,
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

const merged = { number: 318, html_url: pr.url, title: 'Rate limit', state: 'closed', merged_at: '2026-12-15T02:14:59Z', created_at: '2026-12-15T01:53:36Z', head: { ref: 'ENG-412-x' } }

test('a closed session whose PR merged before any poll saw it gets the PR by its branch, asked once', async () => {
  const { s, f } = setup(async () => [merged])
  s.hosts = [host([])]
  s.tickets = ['ENG-412']
  assert.equal(await f.step(), true)
  assert.deepEqual(s.calls, ['repos/acme/pay/pulls?state=all&head=acme%3AENG-412-x'])
  assert.deepEqual(s.links['ENG-412'].work?.prs, [{ forge: 'gh', host: 'github.com', repo: 'acme/pay', number: 318, url: pr.url, title: 'Rate limit', ref: '#318', state: 'merged', at: Date.parse('2026-12-15T01:53:36Z') }])
  assert.equal(await f.step(), false)
  assert.equal(s.calls.length, 1)
})

test('a branch with no PR is looked up once, and a ticket off the board never', async () => {
  const { s, f } = setup(async () => [])
  s.hosts = [host([])]
  await f.step()
  assert.equal(s.calls.length, 0)
  s.tickets = ['ENG-412']
  await f.step()
  s.now += ASK_AGAIN_MS + 1
  await f.step()
  assert.equal(s.calls.length, 1)
  assert.equal(s.links['ENG-412'].work?.prs, undefined)
})

test('a failed look-up logs a warning and is tried again after a while', async () => {
  const { s, f } = setup(async () => {
    throw new Error('offline')
  })
  s.hosts = [host([])]
  s.tickets = ['ENG-412']
  await f.step()
  await f.step()
  assert.equal(s.calls.length, 1)
  assert.deepEqual(s.logs, ['ticket prs not looked up'])
  s.now += ASK_AGAIN_MS + 1
  await f.step()
  assert.equal(s.calls.length, 2)
})

test('with the clock set back an hour, a PR still open is asked about again', async () => {
  const { s, f } = setup(async () => ({ state: 'open' }))
  await f.step()
  s.hosts = [host([])]
  await f.step()
  s.now -= 3_600_000
  await f.step()
  s.now += ASK_AGAIN_MS + 1
  await f.step()
  assert.equal(s.calls.length, 2)
})
