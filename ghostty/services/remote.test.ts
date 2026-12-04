import assert from 'node:assert/strict'
import { mkdtempSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { test } from 'node:test'
import type { Proposal } from '../agents/proposals.ts'
import type { ApiReply } from '../core/api.ts'
import { proposalsOverApi } from './proposals.ts'
import { type Caller, request } from './remote.ts'

process.env.AGENT_HUB_LOG_DIR ??= mkdtempSync(join(tmpdir(), 'remote-'))

// A stand-in for dominusd's proposal routes, for any test of a client that
// settles proposals: `settle` answers each approve, reject and dismiss as
// approval.py would, and sees the request's body.
export type Verb = 'approve' | 'reject' | 'dismiss'
export function proposalApi(settle: (verb: Verb, id: string, body: Record<string, unknown>) => { isOk: boolean; message: string } | Promise<{ isOk: boolean; message: string }>, diff: (q: URLSearchParams) => ApiReply = () => ({ status: 404, body: { title: 'not found' } })): Caller {
  return {
    ensure: async () => true,
    call: async (method, path, body) => {
      const url = new URL(path, 'http://dominusd')
      const m = /^\/v1\/proposals\/([^/]+)(?:\/(approve|reject|diff))?$/.exec(url.pathname)
      if (!m) return { status: 404, body: { title: `no route ${path}` } }
      const id = decodeURIComponent(m[1])
      if (m[2] === 'diff') return diff(url.searchParams)
      const verb: Verb = method === 'DELETE' ? 'dismiss' : (m[2] as Verb)
      const r = await settle(verb, id, (body ?? {}) as Record<string, unknown>)
      if (verb === 'dismiss') return r.isOk ? { status: 204, body: '' } : { status: 409, body: { type: 'running', title: r.message } }
      return { status: 200, body: { ...r, tone: r.isOk ? 'ok' : 'bad' } }
    },
  }
}

const reply = (r: ApiReply | Error): Caller => ({
  ensure: async () => true,
  call: async () => {
    if (r instanceof Error) throw r
    return r
  },
})

test('a call reads back as a Result: its own tone, a problem’s detail, a failed call, and a dominusd that won’t start', async () => {
  assert.deepEqual(await request(reply({ status: 200, body: { isOk: true, tone: 'warn', message: 'Denied' } }), 'POST', '/x'), {
    isOk: true,
    tone: 'warn',
    message: 'Denied',
    data: { isOk: true, tone: 'warn', message: 'Denied' },
  })
  assert.deepEqual(await request(reply({ status: 200, body: { isOk: false, message: 'No' } }), 'POST', '/x'), {
    isOk: false,
    tone: 'bad',
    message: 'No',
    data: { isOk: false, message: 'No' },
  })
  assert.deepEqual(await request(reply({ status: 200, body: { files: [] } }), 'GET', '/x'), { isOk: true, tone: 'ok', message: '', data: { files: [] } })
  assert.deepEqual(await request(reply({ status: 204, body: '' }), 'DELETE', '/x'), { isOk: true, tone: 'ok', message: '' })
  assert.deepEqual(await request(reply({ status: 422, body: { type: 'git-failed', title: 'fatal: bad object' } }), 'GET', '/x'), {
    isOk: false,
    tone: 'bad',
    message: 'fatal: bad object',
    code: 'git-failed',
  })
  assert.deepEqual(await request(reply({ status: 500, body: '' }), 'GET', '/x'), { isOk: false, tone: 'bad', message: 'dominusd answered 500' })
  assert.deepEqual(await request(reply(new Error('connect ECONNREFUSED')), 'GET', '/x'), { isOk: false, tone: 'bad', message: 'connect ECONNREFUSED', code: 'unreachable' })
  let called = false
  const down: Caller = { ensure: async () => false, call: async () => ((called = true), { status: 200, body: {} }) }
  assert.deepEqual(await request(down, 'GET', '/x'), { isOk: false, tone: 'bad', message: "dominusd isn't answering", code: 'down' })
  assert.equal(called, false)
})

test('the proposal actions over the API: approve waits and carries the edit, a dismiss says done', async () => {
  const seen: unknown[] = []
  const paths: string[] = []
  const api = proposalApi((verb, id, body) => (seen.push([verb, id, body]), { isOk: true, message: verb === 'approve' ? 'Pushed' : '' }))
  const c: Caller = { ...api, call: (m, p, b) => (paths.push(`${m} ${p}`), api.call(m, p, b)) }
  const svc = proposalsOverApi(c)
  const p: Proposal = { id: 'a b', kind: 'push', status: 'pending' }
  assert.equal((await svc.approve(p, { body: 'Hi', always: true, drop: ['abc'] })).message, 'Pushed')
  assert.equal((await svc.reject(p)).message, 'Done')
  assert.deepEqual(await svc.dismiss(p), { isOk: true, tone: 'ok', message: 'Done' })
  assert.deepEqual(paths, ['POST /v1/proposals/a%20b/approve?wait=true', 'POST /v1/proposals/a%20b/reject', 'DELETE /v1/proposals/a%20b'])
  assert.deepEqual(seen[0], ['approve', 'a b', { always: true, body: 'Hi', drop: ['abc'] }])
})
