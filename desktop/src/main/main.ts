// The desktop app's main process: one window, dominusd's API and event
// stream passed through to it, and the things a page can't do itself
// (terminals, opening folders, an editor, links).

import { spawn } from 'node:child_process'
import { join } from 'node:path'
import { pathToFileURL } from 'node:url'
import { BrowserWindow, app, ipcMain, shell } from 'electron'
import { errorMessage, logger } from '../../../ghostty/core/log.ts'
import { call, follow } from './api.ts'
import * as pty from './pty.ts'

const log = logger('desktop')
const HERE = import.meta.dirname

let win: BrowserWindow | null = null
let stop: (() => void) | null = null

function createWindow(): void {
  win = new BrowserWindow({
    width: 1440,
    height: 900,
    minWidth: 960,
    minHeight: 600,
    backgroundColor: '#101212',
    title: 'Dominus',
    autoHideMenuBar: true,
    webPreferences: { preload: join(HERE, 'preload.cjs'), contextIsolation: true, nodeIntegration: false, sandbox: false },
  })
  win.on('closed', () => {
    win = null
  })
  // Links open in the browser, never in the app's window.
  win.webContents.setWindowOpenHandler(({ url }) => {
    if (/^https?:/.test(url)) void shell.openExternal(url)
    return { action: 'deny' }
  })
  // Only the app's own page loads in the window, with the preload: any other
  // file is refused, and a web link opens in the browser.
  const own = pathToFileURL(join(HERE, 'index.html')).href
  win.webContents.on('will-navigate', (e, url) => {
    if (url.split('#')[0] === own) return
    e.preventDefault()
    if (/^https?:/.test(url)) void shell.openExternal(url)
  })
  // A reload (the View menu's, or a renderer that crashed) starts the page
  // afresh: the terminals the old page opened would run on unseen.
  win.webContents.on('did-start-loading', () => pty.closeAll())
  win.webContents.on('render-process-gone', () => pty.closeAll())
  void win.loadFile(join(HERE, 'index.html'))
}

const send = (channel: string, ...args: unknown[]) => {
  if (win && !win.isDestroyed()) win.webContents.send(channel, ...args)
}

ipcMain.handle('api:call', async (_e, method: string, path: string, body?: unknown, key?: string) => {
  const t0 = Date.now()
  try {
    const r = await call(method, path, body, undefined, typeof key === 'string' ? key : undefined)
    log.debug('api called', { cmd: [method, path], status: r.status, ms: Date.now() - t0 })
    return r
  } catch (e) {
    log.warn('api call failed', { cmd: [method, path], err: errorMessage(e), ms: Date.now() - t0 })
    return { status: 0, type: '', body: { title: errorMessage(e) } }
  }
})

ipcMain.handle('api:upload', async (_e, path: string, bytes: Uint8Array, type: string) => {
  try {
    return await call('POST', path, undefined, { bytes, type })
  } catch (e) {
    log.warn('upload failed', { path, err: errorMessage(e) })
    return { status: 0, type: '', body: { title: errorMessage(e) } }
  }
})

ipcMain.handle('pty:open', (e, id: string, argv: string[], cwd: string, cols: number, rows: number) => {
  const sender = e.sender
  pty.open(id, argv, cwd, cols, rows, {
    data: (tid, text) => !sender.isDestroyed() && sender.send('pty:data', tid, text),
    exit: (tid, code) => !sender.isDestroyed() && sender.send('pty:exit', tid, code),
  })
})
ipcMain.on('pty:write', (_e, id: string, data: string) => pty.write(id, data))
ipcMain.on('pty:resize', (_e, id: string, cols: number, rows: number) => pty.resize(id, cols, rows))
ipcMain.on('pty:close', (_e, id: string) => pty.close(id))

ipcMain.handle('open:path', async (_e, path: string) => {
  const why = await shell.openPath(path)
  if (why) log.warn('folder not opened', { path, err: why })
  return why
})
ipcMain.handle('open:url', async (_e, url: string) => {
  if (!/^https?:/.test(url)) return 'not a web link'
  await shell.openExternal(url)
  return ''
})
// The editor Alt+E opens: VS Code, in the agent's folder.
ipcMain.handle('open:editor', (_e, path: string) => {
  return new Promise<string>(resolve => {
    const child = spawn('code', [path], { detached: true, stdio: 'ignore' })
    child.on('error', err => {
      log.warn('editor not opened', { path, err: errorMessage(err) })
      resolve(errorMessage(err))
    })
    child.on('spawn', () => {
      child.unref()
      resolve('')
    })
  })
})

app.whenReady().then(() => {
  log.info('desktop started', { pid: process.pid })
  stop = follow(ev => send('api:event', ev))
  createWindow()
})

app.on('window-all-closed', () => {
  stop?.()
  pty.closeAll()
  log.info('desktop stopped', {})
  app.quit()
})
