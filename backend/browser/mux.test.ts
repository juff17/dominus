import assert from 'node:assert/strict'
import { test } from 'node:test'
import { HOST_IDS, mux } from './mux.ts'

const setup = () => {
  const toBrowser: Record<string, unknown>[] = []
  const toClient: Record<string, unknown>[] = []
  const m = mux(text => toBrowser.push(JSON.parse(text)))
  m.attachClient(text => toClient.push(JSON.parse(text)))
  const browser = (msg: Record<string, unknown>) => m.fromBrowser(JSON.stringify(msg))
  return { m, toBrowser, toClient, browser }
}

const attached = (sessionId: string, targetId: string, type = 'page') => ({ method: 'Target.attachedToTarget', params: { sessionId, targetInfo: { targetId, type }, waitingForDebugger: false } })

test('the client’s messages pass through unchanged, and Dominus’s calls get answers the client never sees', async () => {
  const { m, toBrowser, toClient, browser } = setup()
  m.fromClient(JSON.stringify({ id: 1, method: 'Browser.getVersion' }))
  assert.deepEqual(toBrowser.at(-1), { id: 1, method: 'Browser.getVersion' })
  browser({ id: 1, result: { product: 'Chrome' } })
  assert.deepEqual(toClient, [{ id: 1, result: { product: 'Chrome' } }])
  const asked = m.call('Target.getTargets')
  const id = toBrowser.at(-1)?.id as number
  assert.ok(id >= HOST_IDS)
  browser({ id, result: { targetInfos: [] } })
  assert.deepEqual(await asked, { targetInfos: [] })
  assert.equal(toClient.length, 1)
})

test('a client id in the range kept for Dominus is refused, not sent on', () => {
  const { m, toBrowser, toClient } = setup()
  m.fromClient(JSON.stringify({ id: HOST_IDS + 3, method: 'Page.navigate' }))
  assert.equal(toBrowser.length, 0)
  assert.equal(toClient[0]?.id, HOST_IDS + 3)
  assert.ok(toClient[0]?.error)
})

test('when Dominus attaches to a page, the client never hears of that attach, but hears its own', async () => {
  const { m, toBrowser, toClient, browser } = setup()
  const attaching = m.call('Target.attachToTarget', { targetId: 'T1', flatten: true })
  const id = toBrowser.at(-1)?.id as number
  browser(attached('client-s', 'T1'))
  browser(attached('host-s', 'T1'))
  assert.equal(toClient.length, 0, 'held while Dominus waits for its answer')
  browser({ id, result: { sessionId: 'host-s' } })
  assert.deepEqual(await attaching, { sessionId: 'host-s' })
  assert.deepEqual(
    toClient.map(x => (x.params as { sessionId: string }).sessionId),
    ['client-s'],
  )
  const events: string[] = []
  m.onEvent((method, _p, sid) => events.push(`${method}@${sid}`))
  browser({ method: 'Page.screencastFrame', sessionId: 'host-s', params: { data: 'x', sessionId: 1 } })
  browser({ method: 'Page.loadEventFired', sessionId: 'client-s', params: {} })
  assert.deepEqual(events, ['Page.screencastFrame@host-s'])
  assert.equal(toClient.at(-1)?.method, 'Page.loadEventFired')
})

test('acting on a page the client attached makes Dominus follow that page', () => {
  const { m, browser } = setup()
  const followed: string[] = []
  m.onFollow(t => followed.push(t))
  browser(attached('s1', 'PAGE-1'))
  browser(attached('w1', 'WORKER-1', 'service_worker'))
  m.fromClient(JSON.stringify({ id: 2, sessionId: 's1', method: 'Runtime.evaluate', params: {} }))
  m.fromClient(JSON.stringify({ id: 3, sessionId: 's1', method: 'Input.dispatchMouseEvent', params: {} }))
  m.fromClient(JSON.stringify({ id: 4, sessionId: 'w1', method: 'Input.dispatchKeyEvent', params: {} }))
  m.fromClient(JSON.stringify({ id: 5, method: 'Target.activateTarget', params: { targetId: 'PAGE-2' } }))
  assert.deepEqual(followed, ['PAGE-1', 'PAGE-2'])
})

test('a client that goes has its sessions detached and auto-attach turned off, so the next one starts clean', () => {
  const { m, toBrowser, browser } = setup()
  browser(attached('s1', 'PAGE-1'))
  browser(attached('w1', 'WORKER-1', 'worker'))
  toBrowser.length = 0
  m.detachClient()
  assert.equal(m.hasClient(), false)
  assert.deepEqual(
    toBrowser.map(x => [x.method, x.params]),
    [
      ['Target.detachFromTarget', { sessionId: 's1' }],
      ['Target.detachFromTarget', { sessionId: 'w1' }],
      ['Target.setAutoAttach', { autoAttach: false, waitForDebuggerOnStart: false, flatten: true }],
      ['Target.setDiscoverTargets', { discover: false }],
    ],
  )
  assert.ok(toBrowser.every(x => (x.id as number) >= HOST_IDS))
})

test('a reset rejects what Dominus is still waiting for', async () => {
  const { m } = setup()
  const asked = m.call('Target.getTargets')
  m.reset()
  await assert.rejects(asked, /browser closed/)
})

test('a client that goes with the browser sends nothing, since nothing would answer', () => {
  const { m, toBrowser, browser } = setup()
  browser(attached('s1', 'PAGE-1'))
  toBrowser.length = 0
  m.detachClient(false)
  assert.equal(toBrowser.length, 0)
})

test('an attach answered after its client left, and an auto-attach after it, are detached so no page stays paused', () => {
  const { m, toBrowser, browser } = setup()
  m.fromClient(JSON.stringify({ id: 7, method: 'Target.attachToTarget', params: { targetId: 'P9', flatten: true } }))
  m.detachClient()
  toBrowser.length = 0
  browser({ id: 7, result: { sessionId: 'late-s' } })
  browser(attached('auto-s', 'P10'))
  assert.deepEqual(
    toBrowser.map(x => [x.method, (x.params as { sessionId?: string }).sessionId]),
    [
      ['Target.detachFromTarget', 'late-s'],
      ['Target.detachFromTarget', 'auto-s'],
    ],
  )
})

test('a new client may reuse an id the last one left waiting, and gets its own answer', () => {
  const { m, toBrowser, browser } = setup()
  m.fromClient(JSON.stringify({ id: 1, method: 'Page.navigate', params: {} }))
  m.detachClient()
  const got: unknown[] = []
  m.attachClient(text => got.push(JSON.parse(text)))
  m.fromClient(JSON.stringify({ id: 1, method: 'Browser.getVersion' }))
  browser({ id: 1, result: { product: 'Chrome' } })
  assert.deepEqual(got, [{ id: 1, result: { product: 'Chrome' } }])
  assert.equal(toBrowser.filter(x => x.method === 'Target.detachFromTarget').length, 0)
})
