import { EventEmitter } from 'node:events'

export const seen = { opened: /** @type {[kind: string, what: unknown][]} */ ([]), handlers: new Map(), listeners: new Map(), permission: /** @type {any} */ (null), check: /** @type {any} */ (null) }
let last = 0
const windows = new Set()

class Contents extends EventEmitter {
  id = ++last
  /** @type {any} */
  openHandler = null
  setWindowOpenHandler(fn) {
    this.openHandler = fn
  }
  send() {}
  isDestroyed() {
    return false
  }
}

export class BrowserWindow extends EventEmitter {
  static fromWebContents = contents => [...windows].find(w => w.webContents === contents) ?? null
  static fromId = id => [...windows].find(w => w.id === id) ?? null
  static getAllWindows = () => [...windows]
  id = ++last
  webContents = new Contents()
  hash = ''
  isBig = false
  isGone = false
  constructor() {
    super()
    windows.add(this)
  }
  async loadFile(_path, { hash }) {
    this.hash = hash
  }
  close() {
    this.isGone = true
    windows.delete(this)
    this.emit('closed')
  }
  minimize() {}
  restore() {}
  focus() {}
  hide() {}
  show() {}
  maximize() {
    this.isBig = true
  }
  unmaximize() {
    this.isBig = false
  }
  isMaximized() {
    return this.isBig
  }
  isMinimized() {
    return false
  }
  isFocused() {
    return true
  }
  isDestroyed() {
    return this.isGone
  }
}

export const ipcMain = {
  handle: (channel, fn) => void seen.handlers.set(channel, fn),
  on: (channel, fn) => void seen.listeners.set(channel, fn),
}
export const app = Object.assign(new EventEmitter(), { getVersion: () => '1.2.3', requestSingleInstanceLock: () => true, isReady: () => true, whenReady: async () => {}, quit() {}, commandLine: { appendSwitch() {} } })
export const shell = {
  openPath: async path => {
    seen.opened.push(['path', path])
    return ''
  },
  showItemInFolder: path => void seen.opened.push(['path', path]),
  openExternal: async url => void seen.opened.push(['url', url]),
}
export const clipboard = { writeText: async text => void seen.opened.push(['clipboard', text]), write: async () => {} }
export class ClipboardItem {}
export class Tray extends EventEmitter {
  setToolTip() {}
  setContextMenu() {}
  destroy() {}
}
export const Menu = { buildFromTemplate: () => ({}), setApplicationMenu: () => {} }
export const powerMonitor = new EventEmitter()
export const nativeImage = { createFromBitmap: () => ({}) }
export const session = {
  defaultSession: {
    setPermissionRequestHandler(fn) {
      seen.permission = fn
    },
    setPermissionCheckHandler(fn) {
      seen.check = fn
    },
  },
}
