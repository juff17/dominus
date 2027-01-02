import assert from 'node:assert/strict'
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { after, test } from 'node:test'
import type { Agent } from '../../agents/classify.ts'
import type { Context } from '../../server/context.ts'

const TMP = mkdtempSync(join(tmpdir(), 'open-engine-'))
process.env.XDG_RUNTIME_DIR = TMP
process.env.XDG_STATE_HOME = TMP
process.env.AGENT_HUB_SETTINGS = join(TMP, 'settings.json')
after(() => rmSync(TMP, { recursive: true, force: true }))

const { openApprovals } = await import('./open-engine.ts')
const { fileStore } = await import('./engine.ts')

const NOW = Date.now()
const PR = { key: 'github.com/jd/gizmo#7', url: '', number: 7, forge: 'github', repo: 'gizmo', ref: '#7' }
const save = (id: string, more: object) => writeFileSync(join(fileStore().dir, `${id}.json`), JSON.stringify({ id, kind: 'retry', status: 'pending', at: 1, title: id, key: id, session: 's-1', claude_session: 's-1', pr: PR, ...more }))

test('the history holds what was settled before, by who approved it, and each later outcome is told and kept', async () => {
  mkdirSync(fileStore().dir, { recursive: true })
  save('by-user', { status: 'done', result: { ok: true, at: NOW - 4 } })
  save('by-agent', { status: 'done', approved_by: 'agent', result: { ok: true, at: NOW - 3 } })
  save('by-rule', { status: 'done', result: { ok: true, auto: true, at: NOW - 2 } })
  save('waits', {})
  const told: unknown[][] = []
  const ctx = { agents: () => [{ id: 's-1', title: 'Fix retries', pane: null } as Agent], tell: (...a: unknown[]) => void told.push(a) } as Context
  let refreshed = 0
  const needs = { prsOf: () => [], refresh: () => void refreshed++, usersOf: () => [] }
  const { engine, history } = openApprovals(ctx, needs)
  const filed = () => Object.fromEntries(history.list().approvals.map(a => [a.id, [a.outcome, a.by, a.work.agent]]))
  const before = { 'by-user': ['done', 'user', 'Fix retries'], 'by-agent': ['done', 'agent', 'Fix retries'], 'by-rule': ['done', 'auto', 'Fix retries'] }
  assert.deepEqual(filed(), before)

  assert.equal((await engine.reject('waits')).ok, true)
  assert.deepEqual(told, [['approval settled', { id: 'waits', kind: 'retry', handoff: null, retriedJob: null }]])
  assert.deepEqual(filed(), { ...before, waits: ['rejected', 'user', 'Fix retries'] })
  engine.settleCutOff()
  assert.equal(refreshed, 1)

  const again = openApprovals(ctx, needs).history.list().approvals.map(a => a.id)
  assert.deepEqual(again.sort(), ['by-agent', 'by-rule', 'by-user', 'waits'], 'a later start holds each once')
})
