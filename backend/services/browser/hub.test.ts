import assert from 'node:assert/strict'
import { existsSync, mkdirSync, mkdtempSync, rmSync, utimesSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { after, test } from 'node:test'
import { setTimeout as sleep } from 'node:timers/promises'

import { logger } from '../../core/log.ts'
import { fakeChrome } from '../../../tests/fixtures/fake-chrome.ts'
import { type BrowserState, IDLE_MS, PROFILE_DAYS, Problem, browsers } from './hub.ts'
import type { Frame } from './view.ts'

const root = mkdtempSync(join(tmpdir(), 'browsers-'))
after(() => rmSync(root, { recursive: true, force: true }))

const ID = 'a'.repeat(32)
const size = { type: 'size', width: 1100, height: 700, pixelWidth: 2200, pixelHeight: 1400 } as const

function world(find: () => string | null = () => '/usr/bin/chrome') {
  const clock = { now: 0 }
  const launched: ReturnType<typeof fakeChrome>[] = []
  const hub = browsers({
    dir: root,
    log: logger('test'),
    now: () => clock.now,
    find,
    launch: () => {
      const made = fakeChrome()
      launched.push(made)
      return made.chrome
    },
  })
  const states: BrowserState[] = []
  const frames: Frame[] = []
  const watch = () => hub.watch(ID, { state: s => states.push(s), frame: f => frames.push(f) })
  const link = () => {
    const l = { sent: [] as string[], closed: 0, send: (m: string) => void l.sent.push(m), close: () => void l.closed++ }
    return l
  }
  return { hub, clock, launched, states, frames, watch, link }
}

const until = async (done: () => boolean) => {
  // ast-grep-ignore: await-in-loop
  for (let i = 0; i < 100 && !done(); i++) await sleep(5)
  assert.ok(done())
}

test('watching starts nothing: the agent connecting does, and its page shows at the panel’s size', async () => {
  const w = world()
  w.watch()
  await w.hub.act(ID, [size])
  assert.equal(w.launched.length, 0)
  const agent = await w.hub.attach(ID, w.link())
  assert.ok(agent)
  const [chrome] = w.launched
  await until(() => chrome.sent('Page.startScreencast').length > 0)
  assert.deepEqual(chrome.sent('Emulation.setDeviceMetricsOverride').at(-1)?.params, { width: 1100, height: 700, deviceScaleFactor: 2, mobile: false })
  assert.deepEqual([chrome.sent('Page.startScreencast').at(-1)?.params.maxWidth, chrome.sent('Page.startScreencast').at(-1)?.params.maxHeight], [2200, 1400])
  chrome.emit('Page.screencastFrame', { data: 'jpeg', sessionId: 1, metadata: { deviceWidth: 1100, deviceHeight: 700 } }, 'view-1')
  assert.deepEqual(w.frames, [{ data: 'jpeg', width: 1100, height: 700 }])
  await until(() => chrome.sent('Page.screencastFrameAck').length === 1)
  assert.deepEqual([w.states.at(-1)?.isRunning, w.states.at(-1)?.tab], [true, 'one'])
  agent.gone()
  assert.deepEqual([w.states.at(-1)?.isRunning, w.states.at(-1)?.tabs], [false, []])
})

test('a second agent on the same browser, or a made-up id, is turned away', async () => {
  const w = world()
  assert.ok(await w.hub.attach(ID, w.link()))
  assert.equal(await w.hub.attach(ID, w.link()), null)
  assert.equal(await w.hub.attach('../etc', w.link()), null)
  assert.equal(w.launched.length, 1)
  w.hub.close()
})

test('a browser that dies closes the agent’s connection', async () => {
  const w = world()
  const link = w.link()
  await w.hub.attach(ID, link)
  w.launched[0].die()
  assert.equal(link.closed, 1)
})

test('an address typed with no browser running starts one', async () => {
  const w = world()
  w.watch()
  assert.equal(await w.hub.act(ID, [{ type: 'navigate', url: 'https://example.com' }]), null)
  assert.equal(w.launched.length, 1)
  assert.deepEqual(w.launched[0].sent('Page.navigate').at(-1)?.params, { url: 'https://example.com' })
  w.hub.close()
})

test('with no Chrome installed it says so', async () => {
  const w = world(() => null)
  w.watch()
  assert.equal(await w.hub.act(ID, [{ type: 'navigate', url: 'https://example.com' }]), Problem.NoChrome)
  assert.equal(w.states.at(-1)?.problem, Problem.NoChrome)
  assert.equal(await w.hub.attach(ID, w.link()), null)
})

test('a browser nobody watches or uses for a while stops, and an old profile goes', async () => {
  const w = world()
  const link = w.link()
  await w.hub.attach(ID, link)
  const old = join(root, 'b'.repeat(32))
  mkdirSync(old, { recursive: true })
  utimesSync(old, 1, 1)
  w.clock.now = IDLE_MS - 1
  w.hub.sweep()
  assert.equal(link.closed, 0)
  w.clock.now = PROFILE_DAYS * 24 * 60 * 60_000 + 2000
  w.hub.sweep()
  assert.deepEqual([link.closed, existsSync(old)], [1, false])
})

test('a click the page holds, as for a confirm box, doesn’t hold up the answer to it', async () => {
  const w = world()
  await w.hub.attach(ID, w.link())
  const [chrome] = w.launched
  await until(() => chrome.sent('Page.startScreencast').length + chrome.sent('Page.enable').length > 0)
  chrome.hold('Input.dispatchMouseEvent')
  const click = { type: 'mouse', event: 'mousePressed', x: 1, y: 1, button: 'left', buttons: 1, clickCount: 1, modifiers: 0, deltaX: 0, deltaY: 0 } as const
  assert.equal(await w.hub.act(ID, [click, { type: 'dialog', isAccepted: true }]), null)
  assert.equal(chrome.sent('Page.handleJavaScriptDialog').length, 1)
  w.hub.close()
})

test('a size the agent chose is left alone, and Dominus sizes a page only while watched', async () => {
  const w = world()
  await w.hub.act(ID, [size])
  const agent = await w.hub.attach(ID, w.link())
  assert.ok(agent)
  const [chrome] = w.launched
  await w.hub.act(ID, [size])
  assert.equal(chrome.sent('Emulation.setDeviceMetricsOverride').length, 0)
  const unwatch = w.watch()
  await w.hub.act(ID, [size])
  await until(() => chrome.sent('Emulation.setDeviceMetricsOverride').length === 1)
  chrome.emit('Target.attachedToTarget', { sessionId: 'agent-page', targetInfo: { targetId: 'one', type: 'page' } })
  agent.say(JSON.stringify({ id: 1, method: 'Emulation.setDeviceMetricsOverride', params: { width: 375 }, sessionId: 'agent-page' }))
  const methods = chrome.got.map(m => m.method)
  assert.ok(methods.lastIndexOf('Emulation.clearDeviceMetricsOverride') < methods.lastIndexOf('Emulation.setDeviceMetricsOverride'), 'ours is dropped before theirs applies')
  await w.hub.act(ID, [{ ...size, width: 900 }, { type: 'reload' }])
  assert.equal(chrome.sent('Emulation.setDeviceMetricsOverride').filter(m => m.sessionId?.startsWith('view')).length, 1)
  unwatch()
  w.hub.close()
})

test('after a failed start, only asking to start again reports it', async () => {
  const w = world(() => null)
  w.watch()
  assert.equal(await w.hub.act(ID, [{ type: 'navigate', url: 'https://example.com' }]), Problem.NoChrome)
  assert.equal(await w.hub.act(ID, [size]), null)
})
