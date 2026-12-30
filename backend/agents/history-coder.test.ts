import assert from 'node:assert/strict'
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { after, test } from 'node:test'

import type { Job } from './stopped.ts'

const root = mkdtempSync(join(tmpdir(), 'history-coder-test-'))
after(() => rmSync(root, { recursive: true, force: true }))
process.env.DOMINUS_ANTIGRAVITY_DIR = join(root, 'agy')
const { history } = await import('./history.ts')
const { stoppedAgent } = await import('./stopped.ts')

const log = { warn: () => {}, info: () => {} }
const ended: Job = { id: 'job-a', sessionId: 'conv-1', name: '', nameSource: '', cwd: '/r/payments', branch: '', startedAt: 1000, live: false, state: 'done', coder: 'antigravity' }

test('an ended Antigravity agent is in History under its own prompt, and still is after dominusd starts anew', () => {
  const logs = join(root, 'agy', 'brain', 'conv-1', '.system_generated', 'logs')
  mkdirSync(logs, { recursive: true })
  writeFileSync(join(logs, 'transcript_full.jsonl'), `${JSON.stringify({ step_index: 0, source: 'USER_EXPLICIT', type: 'USER_INPUT', created_at: '2026-12-16T10:00:00.000Z', content: '<USER_REQUEST>\nFix the export\n</USER_REQUEST>' })}\n`)
  const open = () => history({ file: join(root, 'history.json'), projects: join(root, 'projects'), log })
  const h = open()
  h.record([ended])
  const seen = [['conv-1', 'Fix the export', 'antigravity']]
  assert.deepEqual(h.list(new Set()).map(p => [p.id, p.title, p.coder]), seen)
  assert.deepEqual(open().list(new Set()).map(p => [p.id, p.title, p.coder]), seen)
  const stopped = stoppedAgent(join(root, 'projects'), { ...ended, state: 'failed' })
  assert.deepEqual([stopped.title, stopped.coder], ['Fix the export', 'antigravity'])
})
