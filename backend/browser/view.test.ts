import assert from 'node:assert/strict'
import { test } from 'node:test'
import { mux } from './mux.ts'
import { type ViewEvent, cdpOf, inputOf, viewer } from './view.ts'

test('input is checked field by field before it reaches the page', () => {
  assert.deepEqual(inputOf({ type: 'mouse', action: 'down', x: 3, y: 4 }), { type: 'mouse', action: 'down', x: 3, y: 4, button: 'left', clicks: 1, modifiers: 0 })
  assert.deepEqual(inputOf({ type: 'key', action: 'down', key: 'a', code: 'KeyA', text: 'a', keyCode: 65 }), { type: 'key', action: 'down', key: 'a', code: 'KeyA', text: 'a', keyCode: 65, modifiers: 0 })
  assert.deepEqual(inputOf({ type: 'nav', action: 'back' }), { type: 'nav', action: 'back' })
  for (const bad of [null, [], { type: 'mouse', action: 'down', x: 'a', y: 1 }, { type: 'key', action: 'down', key: 'x'.repeat(41) }, { type: 'text', text: '' }, { type: 'mouse', action: 'down', x: 1, y: 1, modifiers: 99 }, { type: 'eval', code: '1' }]) {
    assert.equal(inputOf(bad), null, JSON.stringify(bad))
  }
})

test('input becomes the CDP Input calls a real user would make', () => {
  assert.deepEqual(cdpOf({ type: 'mouse', action: 'down', x: 1, y: 2, button: 'left', clicks: 2, modifiers: 0 }), [
    ['Input.dispatchMouseEvent', { type: 'mousePressed', x: 1, y: 2, button: 'left', buttons: 1, clickCount: 2, modifiers: 0 }],
  ])
  assert.equal(cdpOf({ type: 'key', action: 'down', key: 'Enter', code: 'Enter', text: '\r', keyCode: 13, modifiers: 0 })[0][1].type, 'keyDown')
  assert.equal(cdpOf({ type: 'key', action: 'down', key: 'ArrowLeft', code: 'ArrowLeft', text: '', keyCode: 37, modifiers: 0 })[0][1].type, 'rawKeyDown')
  assert.deepEqual(cdpOf({ type: 'text', text: 'pasted' }), [['Input.insertText', { text: 'pasted' }]])
})

function fakeBrowser(pages: { targetId: string; url: string }[]) {
  const sent: { method: string; params: Record<string, unknown>; sessionId?: string }[] = []
  let n = 0
  const m = mux(text => {
    const msg = JSON.parse(text)
    sent.push(msg)
    const result =
      msg.method === 'Target.getTargets'
        ? { targetInfos: pages.map(p => ({ ...p, type: 'page', title: p.url })) }
        : msg.method === 'Target.attachToTarget'
          ? { sessionId: `host-${++n}-${msg.params.targetId}` }
          : {}
    setImmediate(() => m.fromBrowser(JSON.stringify({ id: msg.id, result })))
  })
  return { m, sent }
}

const settle = () => new Promise(r => setTimeout(r, 20))

test('a viewer sees the newest page, follows the agent to the page it acts on, and stays on a tab it picks', async () => {
  const pages = [
    { targetId: 'A', url: 'https://a.test' },
    { targetId: 'B', url: 'https://b.test' },
  ]
  const { m, sent } = fakeBrowser(pages)
  m.attachClient(() => {})
  m.fromBrowser(JSON.stringify({ method: 'Target.attachedToTarget', params: { sessionId: 'pw-A', targetInfo: { targetId: 'A', type: 'page' } } }))
  const v = viewer(m, 60_000)
  const events: ViewEvent[] = []
  v.started()
  const remove = v.add({ send: e => events.push(e) })
  await settle()
  const screencasting = () => sent.filter(s => s.method === 'Page.startScreencast').map(s => s.sessionId)
  assert.deepEqual(v.tabs().active, 'B', 'the newest page first')
  assert.deepEqual(screencasting(), ['host-1-B'])

  m.fromClient(JSON.stringify({ id: 9, sessionId: 'pw-A', method: 'Input.dispatchMouseEvent', params: {} }))
  await settle()
  assert.equal(v.tabs().active, 'A', 'followed the agent')
  assert.ok(sent.some(s => s.method === 'Page.stopScreencast' && s.sessionId === 'host-1-B'))

  v.pick('B')
  await settle()
  m.fromClient(JSON.stringify({ id: 10, sessionId: 'pw-A', method: 'Page.navigate', params: {} }))
  await settle()
  assert.equal(v.tabs().active, 'B', 'a picked tab holds')
  assert.equal(v.tabs().isFollowing, false)

  m.fromBrowser(JSON.stringify({ method: 'Page.screencastFrame', sessionId: v.tabs().active && screencasting().at(-1), params: { data: 'jpeg', sessionId: 5, metadata: { deviceWidth: 1280, deviceHeight: 800 } } }))
  assert.deepEqual(events.at(-1), { type: 'frame', data: 'jpeg', width: 1280, height: 800 })
  assert.ok(sent.some(s => s.method === 'Page.screencastFrameAck' && s.params.sessionId === 5))

  remove()
  await settle()
  assert.equal(sent.at(-1)?.method, 'Target.detachFromTarget', 'the last viewer leaving ends the screencast')
})

test('a busy viewer skips frames but still gets every state and tab change', async () => {
  const { m } = fakeBrowser([{ targetId: 'A', url: 'about:blank' }])
  const v = viewer(m, 60_000)
  const events: ViewEvent[] = []
  v.add({ send: e => events.push(e), isBusy: () => true })
  v.started()
  await settle()
  const sid = [...events].length
  m.fromBrowser(JSON.stringify({ method: 'Page.screencastFrame', sessionId: 'host-1-A', params: { data: 'x', sessionId: 1, metadata: {} } }))
  assert.ok(!events.slice(sid).some(e => e.type === 'frame'))
  v.stopped()
  assert.deepEqual(events.at(-2), { type: 'state', isRunning: false })
})
