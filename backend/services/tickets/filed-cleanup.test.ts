import assert from 'node:assert/strict'
import { mkdtempSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { test } from 'node:test'
import { rulesWith } from '../../settings/rule-fixtures.test.ts'

import type { Agent } from '../../agents/classify.ts'
import type { Settings } from '../../settings/catalog.ts'
import { closable } from '../../agents/control.ts'
import { bad, info, ok } from '../../core/result.ts'
import { type FiledWorld, closeFiledWriters } from './filed-cleanup.ts'
import { draftStore, filedOk, newDraft, saveByAgent, withWriter } from './drafts.ts'

const NOW = 1_800_000_000_000
const FILED = { key: 'AB-71', url: 'https://x/browse/AB-71', at: NOW, attached: 0 }

const bg = (jobId: string, state: Agent['state']): Agent => ({ id: `a-${jobId}`, kind: 'bg', title: 'x', jobId, state, stopped: false, pid: 9, monitors: [], pane: null }) as unknown as Agent

function world(o: { on?: boolean; closes?: boolean; jobs?: string[] } = {}) {
  const dir = mkdtempSync(join(tmpdir(), 'filed-'))
  const store = draftStore(dir)
  let d = newDraft({ provider: 'jira', board: { id: '3', name: 'b', project: 'AB' }, ask: 'x', repo: '', skill: '', images: [] }, NOW, 'dabcdef123')
  for (const jobId of o.jobs ?? ['job1']) d = withWriter(d, { name: `draft-${jobId}`, at: NOW - 60_000, jobId })
  store.put(filedOk(saveByAgent(d, { title: 'T', body: 'b', version: 0 }, NOW), FILED, o.closes ?? true))
  const agents: Agent[] = []
  const closed: string[] = []
  const prefs = { on: o.on ?? true }
  const w: FiledWorld = {
    store,
    settings: () => ({ automations: rulesWith({ 'jira-filed-draft-close': { isOn: prefs.on } }) }) as unknown as Settings,
    agents: () => agents,
    closable,
    close: async a => {
      closed.push(a.id)
      return ok('')
    },
    now: () => NOW,
    log: { info: () => {}, warn: () => {}, error: () => {} },
  }
  return { w, agents, closed, prefs, dir, left: () => store.get('dabcdef123')?.closing.map(l => l.jobId) }
}

test('a filed ticket’s writer closes once it is idle, and only once', async () => {
  const { w, agents, closed, left } = world()
  agents.push(bg('job1', 'working'), bg('other', 'idle'))
  await closeFiledWriters(w)
  assert.deepEqual([closed, left()], [[], ['job1']])
  agents[0] = bg('job1', 'idle')
  await closeFiledWriters(w)
  await closeFiledWriters(w)
  assert.deepEqual([closed, left()], [['a-job1'], []])
})

test('every writer the draft had closes, each when it is idle', async () => {
  const { w, agents, closed, left } = world({ jobs: ['job1', 'job2'] })
  agents.push(bg('job1', 'done'), bg('job2', 'working'))
  await closeFiledWriters(w)
  assert.deepEqual([closed, left()], [['a-job1'], ['job2']])
})

test('a writer still to close survives a restart of dominusd', async () => {
  const { w, agents, closed, dir } = world()
  agents.push(bg('job1', 'idle'))
  await closeFiledWriters({ ...w, store: draftStore(dir) })
  assert.deepEqual(closed, ['a-job1'])
})

test('a ticket filed with the setting off never closes its writer, and turning it off drops what waits', async () => {
  const off = world({ closes: false })
  off.agents.push(bg('job1', 'idle'))
  await closeFiledWriters(off.w)
  assert.deepEqual(off.closed, [])

  const turned = world()
  turned.agents.push(bg('job1', 'idle'))
  turned.prefs.on = false
  await closeFiledWriters(turned.w)
  turned.prefs.on = true
  await closeFiledWriters(turned.w)
  assert.deepEqual([turned.closed, turned.left()], [[], []])
})

test('a writer that got busy is tried again; one that failed to close, stopped or left is not', async () => {
  const busy = world()
  busy.agents.push(bg('job1', 'idle'))
  await closeFiledWriters({ ...busy.w, close: async () => info('', 'cannot-close') })
  assert.deepEqual(busy.left(), ['job1'])
  await closeFiledWriters({ ...busy.w, agents: () => null })
  assert.deepEqual(busy.left(), ['job1'])
  await closeFiledWriters({ ...busy.w, close: async () => bad('claude stop failed') })
  assert.deepEqual(busy.left(), [])

  const stopped = world()
  stopped.agents.push({ ...bg('job1', 'idle'), stopped: true })
  await closeFiledWriters(stopped.w)
  assert.deepEqual([stopped.closed, stopped.left()], [[], []])

  const gone = world()
  await closeFiledWriters(gone.w)
  assert.deepEqual(gone.left(), [])
})

test('a writer that is gone is no longer waited for after the clock was set back', async () => {
  const { w, left } = world()
  await closeFiledWriters({ ...w, now: () => NOW - 3_600_000 })
  assert.deepEqual(left(), [])
})
