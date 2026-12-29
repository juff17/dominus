import assert from 'node:assert/strict'
import { EventEmitter } from 'node:events'
import { test } from 'node:test'
import type { BrowserWindow } from 'electron'
import { MOST_POPOUTS, type OpenWindow, windowList } from './windows.ts'

class FakeWindow extends EventEmitter {
  static next = 0
  id = ++FakeWindow.next
  heard: unknown[][] = []
  webContents = Object.assign(new EventEmitter(), { id: this.id + 1000, send: (...a: unknown[]) => void this.heard.push(a) })
  isGone = false
  isFront = false
  isSmall = false
  did: string[] = []
  comesForward = true
  asked: string | undefined
  constructor(asked: string | undefined) {
    super()
    this.asked = asked
  }
  isDestroyed = () => this.isGone
  isFocused = () => this.isFront
  isMinimized = () => this.isSmall
  restore = () => void (this.isSmall = false)
  hide = () => void this.did.push('hide')
  show = () => void this.did.push('show')
  focus = () => void (this.isFront = this.comesForward)
  close = () => {
    this.isGone = true
    this.emit('closed')
  }
}

function desk() {
  const made: FakeWindow[] = []
  const gone: number[] = []
  const lists: OpenWindow[][] = []
  const mains: number[] = []
  const quiet = { info: () => {}, warn: () => {} }
  const windows = windowList({
    create: o => {
      const win = new FakeWindow(o.hash)
      made.push(win)
      return win as unknown as BrowserWindow
    },
    onChange: open => lists.push(open),
    onGone: owner => gone.push(owner),
    onMainOpened: () => mains.push(made.length),
    log: quiet,
  })
  return { made, gone, lists, mains, windows, at: (i: number) => made[i] as FakeWindow }
}

const session = { kind: 'agent', id: 's-1' }

test('every live window hears an update, and a closed one hears nothing', async () => {
  const { windows, at } = desk()
  await windows.openMain()
  await windows.openPopout(session)
  windows.send('api:event', 1)
  at(1).close()
  windows.send('api:event', 2)
  assert.deepEqual(at(0).heard, [['api:event', 1], ['api:event', 2]])
  assert.deepEqual(at(1).heard, [['api:event', 1]])
})

test('opening the main window is told each time it opens anew, not when it comes forward or a pop-out opens', async () => {
  const { windows, mains, at } = desk()
  await windows.openMain()
  assert.deepEqual(mains, [1])
  await windows.openMain()
  windows.bringMain()
  await windows.openPopout(session)
  assert.deepEqual(mains, [1])
  at(0).close()
  windows.bringMain()
  assert.deepEqual(mains, [1, 3], 'from the tray icon')
  at(2).close()
  await windows.openMain()
  assert.deepEqual(mains, [1, 3, 4], 'from the launcher')
})

test('only the window that was maximized hears about it', async () => {
  const { windows, at } = desk()
  await windows.openMain()
  await windows.openPopout(session)
  at(1).emit('maximize')
  assert.deepEqual(at(0).heard, [])
  assert.deepEqual(at(1).heard, [['win:maximized', true]])
})

test('a reload, a crash and a close each let go of that window’s own things', async () => {
  const { windows, gone, at } = desk()
  await windows.openMain()
  await windows.openPopout(session)
  at(1).webContents.emit('did-start-navigation', { isMainFrame: true, isSameDocument: true })
  at(1).webContents.emit('did-start-navigation', { isMainFrame: false, isSameDocument: false })
  assert.deepEqual(gone, [], 'a new hash is not a reload')
  at(1).webContents.emit('did-start-navigation', { isMainFrame: true, isSameDocument: false })
  at(1).webContents.emit('render-process-gone')
  at(1).close()
  assert.deepEqual(gone, [at(1).webContents.id, at(1).webContents.id, at(1).webContents.id])
})

test('popping out the same thing again brings its window forward', async () => {
  const { windows, made, at } = desk()
  assert.equal(await windows.openPopout(session), '')
  at(0).isSmall = true
  assert.equal(await windows.openPopout(session), '')
  assert.equal(made.length, 1)
  assert.equal(at(0).isSmall, false)
  assert.equal(at(0).isFront, true)
  await windows.openPopout({ ...session, tab: 'changes' })
  assert.equal(made.length, 2)
})

test('a window the desktop won’t bring forward is hidden and shown once, and stays the same window', async () => {
  const { windows, made, at } = desk()
  await windows.openPopout(session)
  at(0).comesForward = false
  await Promise.all([windows.openPopout(session), windows.openPopout(session)])
  assert.equal(made.length, 1)
  assert.deepEqual(at(0).did, ['hide', 'show'])
})

test('a window closed while it is coming forward stays closed', async () => {
  const { windows, made, at } = desk()
  await windows.openPopout(session)
  at(0).comesForward = false
  const asked = windows.openPopout(session)
  at(0).close()
  assert.equal(await asked, '')
  assert.equal(made.length, 1)
  assert.deepEqual(at(0).did, [])
})

test('an unknown address and one window too many are refused with a reason', async () => {
  const { windows, made } = desk()
  await windows.openMain()
  assert.match(await windows.openPopout({ kind: 'page', page: 'settings' }), /can’t open/)
  for (let i = 0; i < MOST_POPOUTS; i++) assert.equal(await windows.openPopout({ kind: 'agent', id: `s-${i}` }), '')
  assert.match(await windows.openPopout({ kind: 'agent', id: 's-new' }), /12 windows are open/)
  assert.equal(made.length, MOST_POPOUTS + 1)
  assert.equal(await windows.openPopout({ kind: 'agent', id: 's-0' }), '', 'an open one still comes forward')
})

test('the main window opens again once it is gone, and pop-outs stay', async () => {
  const { windows, made, at } = desk()
  await windows.openMain()
  await windows.openPopout(session)
  at(0).close()
  assert.deepEqual(windows.list(), [{ id: at(1).id, address: session }])
  await windows.openMain()
  assert.equal(made.length, 3)
  await windows.openMain()
  assert.equal(made.length, 3)
  assert.equal(at(1).asked, 'pop/agent/s-1')
  assert.equal(at(2).asked, undefined)
  assert.deepEqual(windows.list().map(w => w.address), [session, null])
})

test('a route goes to the open main window, or opens one there', async () => {
  const { windows, made, at } = desk()
  const route = { screen: 'session', agentId: 's-1' }
  await windows.openMain()
  await windows.openMain(route)
  assert.deepEqual(at(0).heard, [['win:go', route]])
  at(0).close()
  await windows.openMain(route)
  assert.equal(made.length, 2)
  assert.match(at(1).asked ?? '', /^go\//)
})

test('a pop-out that changed tabs is found at its new tab, and only pop-outs close by id', async () => {
  const { windows, made, at } = desk()
  await windows.openMain()
  await windows.openPopout({ ...session, tab: 'terminal' })
  windows.moveTo(at(1).id, 'changes')
  windows.moveTo(at(1).id, 'nope')
  windows.moveTo(at(0).id, 'changes')
  assert.deepEqual(windows.list().map(w => w.address), [null, { ...session, tab: 'changes' }])
  await windows.openPopout({ ...session, tab: 'changes' })
  assert.equal(made.length, 2)
  windows.closePopout(at(0).id)
  windows.closePopout(at(1).id)
  assert.deepEqual([at(0).isGone, at(1).isGone], [false, true])
})

test('the tray brings the main window to this desktop, leaves a focused one alone, and opens a closed one', async () => {
  const { windows, made, at } = desk()
  windows.bringMain()
  assert.equal(made.length, 1)
  at(0).isSmall = true
  windows.bringMain()
  assert.equal(at(0).isSmall, false)
  assert.deepEqual(at(0).did, ['hide', 'show'])
  at(0).isFront = true
  windows.bringMain()
  assert.deepEqual(at(0).did, ['hide', 'show'])
  await windows.openPopout(session)
  at(0).close()
  windows.bringMain()
  assert.equal(made.length, 3)
  assert.deepEqual(at(1).did, [])
})
