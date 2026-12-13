import assert from 'node:assert/strict'
import { test } from 'node:test'

import type { HostResult, Pr } from './forge.ts'
import { MOST_TRIES, mergeWatch, stateOf, statePath } from './merges.ts'

const quiet = { debug: () => {}, info: () => {}, warn: () => {} }
const pr = (number: number): Pr => ({ forge: 'gh', host: 'github.com', repo: 'u/app', number, head: `b${number}`, url: `https://github.com/u/app/pull/${number}` }) as Pr
const host = (prs: Pr[], ok = true): HostResult => ({ forge: 'gh', host: 'github.com', me: 'me', at: 1, ms: 1, prs, ...(ok ? { ok: true } : { ok: false, why: 'failed', err: 'down' }) }) as HostResult

function watch(answers: Record<string, unknown[]>) {
  const calls: string[] = []
  const w = mergeWatch({
    call: async (_forge, _host, path) => {
      calls.push(path)
      const next = answers[path]?.shift()
      if (next instanceof Error) throw next
      return next
    },
    log: quiet,
  })
  return { w, calls }
}

test('reads the state of a GitHub PR and a GitLab MR', () => {
  assert.equal(stateOf('gh', { state: 'closed', merged: true }), 'merged')
  assert.equal(stateOf('gh', { state: 'closed', merged_at: '2026-12-01T00:00:00Z' }), 'merged')
  assert.equal(stateOf('gh', { state: 'closed', merged: false }), 'closed')
  assert.equal(stateOf('gh', { state: 'open' }), 'open')
  assert.equal(stateOf('gl', { state: 'merged' }), 'merged')
  assert.equal(stateOf('gl', { state: 'closed' }), 'closed')
  assert.equal(statePath({ forge: 'gl', repo: 'g/sub/api', number: 4 }), 'projects/g%2Fsub%2Fapi/merge_requests/4')
  assert.equal(statePath({ forge: 'gh', repo: 'u/app', number: 4 }), 'repos/u/app/pulls/4')
})

test('the first list is only remembered, so nothing counts as merged', async () => {
  const { w, calls } = watch({})
  assert.deepEqual(await w.seen([host([pr(1)])]), [])
  assert.deepEqual(calls, [])
})

test('a PR that leaves the list counts only once the host confirms it merged', async () => {
  const { w } = watch({ 'repos/u/app/pulls/1': [{ merged: true }], 'repos/u/app/pulls/2': [{ state: 'closed', merged: false }], 'repos/u/app/pulls/3': [{ state: 'open' }] })
  await w.seen([host([pr(1), pr(2), pr(3), pr(4)])])
  const merged = await w.seen([host([pr(4)])])
  assert.deepEqual(
    merged.map(p => p.number),
    [1],
  )
  assert.equal(merged[0].head, 'b1')
})

test('a host that failed to read drops nothing', async () => {
  const { w, calls } = watch({})
  await w.seen([host([pr(1)])])
  assert.deepEqual(await w.seen([host([], false)]), [])
  assert.deepEqual(calls, [])
})

test('a state that cannot be read is asked again on the next list, then given up', async () => {
  const answers = { 'repos/u/app/pulls/1': [...Array.from({ length: MOST_TRIES - 1 }, () => new Error('down')), { merged: true }] }
  const { w, calls } = watch(answers)
  await w.seen([host([pr(1)])])
  for (let i = 0; i < MOST_TRIES - 1; i++) assert.deepEqual(await w.seen([host([])]), [])
  assert.deepEqual(
    (await w.seen([host([])])).map(p => p.number),
    [1],
  )
  assert.equal(calls.length, MOST_TRIES)
  assert.deepEqual(await w.seen([host([])]), [])

  const failing = watch({ 'repos/u/app/pulls/2': Array.from({ length: MOST_TRIES + 2 }, () => new Error('down')) })
  await failing.w.seen([host([pr(2)])])
  for (let i = 0; i < MOST_TRIES + 2; i++) await failing.w.seen([host([])])
  assert.equal(failing.calls.length, MOST_TRIES)
})

test('a PR that comes back to the list is no longer asked about', async () => {
  const { w, calls } = watch({ 'repos/u/app/pulls/1': [new Error('down')] })
  await w.seen([host([pr(1)])])
  await w.seen([host([])])
  await w.seen([host([pr(1)])])
  await w.seen([host([pr(1)])])
  assert.equal(calls.length, 1)
})
