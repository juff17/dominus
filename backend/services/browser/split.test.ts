import assert from 'node:assert/strict'
import { test } from 'node:test'

import { logger } from '../../core/log.ts'
import { splitCdp } from './split.ts'

async function world() {
  const wrote: { id: number; method: string; sessionId?: string }[] = []
  const agent: Record<string, unknown>[] = []
  const view: string[] = []
  const active: string[] = []
  const split = splitCdp(m => wrote.push(JSON.parse(m)), logger('test'))
  const chrome = (m: object) => split.chromeSays(JSON.stringify(m))
  const opened = split.open()
  chrome({ method: 'Target.attachedToTarget', params: { sessionId: 'browser', targetInfo: { type: 'browser' } } })
  chrome({ id: wrote[0].id, result: { sessionId: 'browser' } })
  await opened
  split.agent(m => agent.push(JSON.parse(m)))
  split.onView(method => view.push(method))
  split.onActive(id => active.push(id))
  const agentSays = (m: object) => split.agentSays(JSON.stringify(m))
  return { split, wrote, agent, view, active, chrome, agentSays }
}

test('each client gets its own answers, under the ids it asked with', async () => {
  const w = await world()
  const mine = w.split.call('Target.getTargets')
  w.agentSays({ id: 2, method: 'Browser.getVersion' })
  const [, view, agent] = w.wrote
  assert.notEqual(view.id, agent.id)
  w.chrome({ id: agent.id, result: { from: 'agent' } })
  w.chrome({ id: view.id, result: { from: 'view' } })
  assert.deepEqual(w.agent, [{ id: 2, result: { from: 'agent' } }])
  assert.deepEqual(await mine, { from: 'view' })
})

test('what Dominus attaches to never reaches the agent', async () => {
  const w = await world()
  w.chrome({ method: 'Target.attachedToTarget', sessionId: 'browser', params: { sessionId: 'mine', targetInfo: { type: 'page', targetId: 't' } } })
  w.chrome({ method: 'Page.screencastFrame', sessionId: 'mine', params: {} })
  w.chrome({ method: 'Target.detachedFromTarget', params: { sessionId: 'mine' } })
  assert.deepEqual(w.agent, [])
  assert.deepEqual(w.view, ['Target.attachedToTarget', 'Page.screencastFrame'])
})

test('the page the agent acts on is named, and reading one is not acting', async () => {
  const w = await world()
  w.chrome({ method: 'Target.attachedToTarget', params: { sessionId: 's', targetInfo: { type: 'page', targetId: 't' } } })
  w.agentSays({ id: 1, method: 'Runtime.evaluate', sessionId: 's' })
  assert.deepEqual(w.active, [])
  w.agentSays({ id: 2, method: 'Input.dispatchMouseEvent', sessionId: 's' })
  assert.deepEqual(w.active, ['t'])
  assert.equal(w.agent.length, 1)
})

test('a call Chrome never answers fails, and so never holds up what comes after', async () => {
  const split = splitCdp(() => {}, logger('test'), 5)
  const keep = setTimeout(() => {}, 1000)
  await assert.rejects(split.call('Page.enable'), /didn’t answer/)
  clearTimeout(keep)
})
