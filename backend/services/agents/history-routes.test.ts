import assert from 'node:assert/strict'
import { test } from 'node:test'
import type { Agent } from '../../agents/classify.ts'
import type { Past } from '../../agents/history.ts'
import { launch } from '../../agents/launch.ts'
import type { BgStarted, Start } from '../../agents/start.ts'
import type { Tell } from '../../server/module.ts'
import { tellingReopens } from './history-routes.ts'

const PLAN = launch({ kind: 'task', cwd: '/work', coder: 'claude', name: 'x', model: '', mode: '', effort: '' })
const began = (jobId: string): BgStarted => ({ err: jobId ? '' : 'not trusted', ran: !!jobId, out: '', name: 'x', jobId })

test('a session that starts again under a new job is told of, also once its folder is trusted, and a failed start is not', async () => {
  const told: unknown[] = []
  const tell: Tell = (...event) => void told.push(event)
  let kept = { id: 's1', jobId: 'job-1' } as Past
  let next = ''
  const start: Start = async () => {
    kept = { ...kept, jobId: next || kept.jobId }
    return began(next)
  }
  const again = tellingReopens(start, { agents: () => [{ id: 'other' }] as Agent[], tell }, { find: (id, onBoard) => (id === kept.id && !onBoard.has(id) ? kept : undefined) })
  const reopen = (id: string) => again(PLAN, '/work', { id, kind: 'agent', again: async () => ({ isOk: true, message: '' }) })
  assert.equal((await reopen('s1')).jobId, '')
  assert.deepEqual(told, [])
  next = 'job-2'
  assert.equal((await reopen('s1')).jobId, 'job-2')
  await reopen('s2')
  assert.deepEqual(told, [['agent reopened', { id: 's1', from: 'job-1', jobId: 'job-2' }]])
})

test('a conversation from before a /clear is reopened as an agent of its own, and the one that goes on keeps its job’s links', async () => {
  const told: unknown[] = []
  const board = [{ id: 's2', jobId: 'job-1', formerIds: ['s1'] }] as unknown as Agent[]
  const again = tellingReopens(async () => began('job-2'), { agents: () => board, tell: (...event) => void told.push(event) }, { find: id => (id === 's1' ? ({ id, jobId: 'job-1' } as Past) : undefined) })
  const reopen = () => again(PLAN, '/work', { id: 's1', kind: 'agent', again: async () => ({ isOk: true, message: '' }) })
  await reopen()
  assert.deepEqual(told, [], 'job-1 still runs')
  board.length = 0
  await reopen()
  assert.deepEqual(told, [['agent reopened', { id: 's1', from: 'job-1', jobId: 'job-2' }]])
})
