import assert from 'node:assert/strict'
import { test } from 'node:test'

import type { Agent } from '../agents/classify.ts'
import type { ApiReply } from '../core/api.ts'
import { agentsOverApi } from './agents-client.ts'
import type { Caller } from './remote.ts'

function fake(answer: (method: string, path: string, body: unknown) => ApiReply) {
  const sent: { method: string; path: string; body: unknown }[] = []
  const c: Caller = {
    ensure: async () => true,
    call: async (method, path, body) => {
      sent.push({ method, path, body })
      return answer(method, path, body)
    },
  }
  return { c, sent }
}

const ok = (message: string): ApiReply => ({ status: 200, body: { isOk: true, tone: 'ok', message } })
const idle = { id: 's 1', title: 'Fix it', state: 'idle', pane: null, jobId: 'job-1', monitors: [] } as unknown as Agent

test('a start sends New agent’s task as POST /v1/agents takes it, and names the agent as launch would', async () => {
  const { c, sent } = fake(() => ok('Started fix-it'))
  const r = await agentsOverApi(c, () => []).start({ kind: 'task', cwd: '/p', prompt: 'fix it', model: 'opus', mode: 'auto', effort: 'high', chrome: false, sandbox: true, worktree: true })
  assert.deepEqual(sent, [
    { method: 'POST', path: '/v1/agents?wait=true', body: { folder: '/p', prompt: 'fix it', model: 'opus', permissionMode: 'auto', effort: 'high', hasChrome: false, isSandboxed: true, inWorktree: true } },
  ])
  assert.deepEqual([r.isOk, r.message, r.data?.name], [true, 'Started fix-it', 'fix-it'])
})

test('a refusal dominusd answers with reads as the check’s own; one it can check here asks nothing', async () => {
  const { c, sent } = fake(() => ({ status: 409, body: { type: 'cannot-close', title: 'Only Done and Idle agents close from here' } }))
  const svc = agentsOverApi(c, () => [idle])
  const r = await svc.close(idle, '')
  assert.deepEqual([r.isOk, r.tone, r.code, r.message], [false, 'info', 'cannot-close', 'Only Done and Idle agents close from here'])
  // With the way its question said it would close, which dominusd holds it to.
  assert.deepEqual(sent.map(s => [s.path, s.body]), [['/v1/agents/s%201/close', { place: '', how: 'job' }]])
  const notStopped = await svc.restart(idle)
  assert.equal(notStopped.code, 'not-stopped')
  const gone = await agentsOverApi(c, () => []).close(idle, 'tab 2')
  assert.equal(gone.code, 'cannot-close')
  assert.equal(sent.length, 1, 'neither asked dominusd')
})
