// The desktop app's main process: one window, dominusd's API and event
// stream passed through to it, and the things a page can't do itself
// (terminals, opening folders, an editor, links).

import { spawn } from 'node:child_process'
import { basename, isAbsolute, join } from 'node:path'
import { pathToFileURL } from 'node:url'
import { BrowserWindow, app, clipboard, ipcMain, shell } from 'electron'
import { envFromExample } from '../../../ghostty/core/editor.ts'
import { envFile } from '../../../ghostty/settings/env.ts'
import { errorMessage, logger } from '../../../ghostty/core/log.ts'
import { type Backend, type Target, backendOf, defaultAppName, editorTarget, folderTarget, openOrFocus, pageTarget } from '../../../ghostty/core/windows.ts'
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
    // The app draws its own title bar (titlebar.tsx), in the theme, as
    // Discord does, rather than the window manager's.
    frame: false,
    // Sandboxed: the page draws agents' output, PR and Jira text and diagram
    // images. The preload needs only contextBridge and ipcRenderer.
    webPreferences: { preload: join(HERE, 'preload.cjs'), contextIsolation: true, nodeIntegration: false, sandbox: true },
  })
  win.on('closed', () => {
    win = null
  })
  // The title bar's maximize button shows restore while the window fills
  // the screen, however it got there (the button, a double-click, a key).
  win.on('maximize', () => send('win:maximized', true))
  win.on('unmaximize', () => send('win:maximized', false))
  // Links open in the browser, never in the app's window.
  win.webContents.setWindowOpenHandler(({ url }) => {
    if (/^https?:/.test(url)) void openUrl(url)
    return { action: 'deny' }
  })
  // Only the app's own page loads in the window, with the preload: any other
  // file is refused, and a web link opens in the browser.
  const own = pathToFileURL(join(HERE, 'index.html')).href
  win.webContents.on('will-navigate', (e, url) => {
    if (url.split('#')[0] === own) return
    e.preventDefault()
    if (/^https?:/.test(url)) void openUrl(url)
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

// The title bar's buttons.
ipcMain.on('win:minimize', () => win?.minimize())
ipcMain.on('win:maximize', () => {
  if (!win) return
  if (win.isMaximized()) win.unmaximize()
  else win.maximize()
})
ipcMain.on('win:close', () => win?.close())
ipcMain.handle('win:isMaximized', () => win?.isMaximized() ?? false)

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

// Whatever opens outside the app, a folder, the editor or a page, comes to
// the front in the window that already shows it, on whichever desktop
// that's on, and opens only when none does (core/windows.ts). The window
// manager is asked once; the default apps' names each time, as they change.
let windows: Promise<Backend | null> | null = null
const backend = (): Promise<Backend | null> => {
  windows ??= backendOf().then(b => {
    log.info('window backend', { name: b?.name ?? 'none' })
    return b
  })
  return windows
}
const shown = async (target: Target, open: () => Promise<string>): Promise<string> => openOrFocus(target, open, { backend: await backend(), log })

// A folder or file to open comes from the window: an absolute path only,
// so nothing reads as an option to code or as a path from elsewhere.
const isPath = (p: unknown): p is string => typeof p === 'string' && isAbsolute(p)
ipcMain.handle('open:path', async (_e, path: unknown) => {
  if (!isPath(path)) return 'not a path'
  const why = await shown(folderTarget(path, await defaultAppName('inode/directory')), () => shell.openPath(path))
  if (why) log.warn('folder not opened', { path, err: why })
  return why
})
async function openUrl(url: string): Promise<string> {
  return shown(pageTarget(url, await defaultAppName('x-scheme-handler/https')), async () => {
    try {
      await shell.openExternal(url)
      return ''
    } catch (err) {
      log.warn('link not opened', { url, err: errorMessage(err) })
      return errorMessage(err)
    }
  })
}
ipcMain.handle('open:url', (_e, url: string) => (/^https?:/.test(url) ? openUrl(url) : 'not a web link'))
// The editor Alt+E opens, through Alt+E's own script: Settings › Editor's
// app, whether the repo's root or the folder opens, and in which window. An
// editor reuses a window that has the folder open; the front is ours to
// bring it to.
const EDITOR = join(process.env.DOMINUS_REPO ?? join(HERE, '..', '..'), 'ghostty', 'bin', 'ghostty-editor')
ipcMain.handle('open:editor', (_e, path: unknown) => (!isPath(path) ? 'not a path' : inEditor('--dir', path)))
// A changed file at a line, from a session's Changes tab.
ipcMain.handle('open:file', (_e, path: unknown, line: unknown) => (!isPath(path) ? 'not a path' : inEditor('--file', path, Number.isInteger(line) && (line as number) > 0 ? (line as number) : 0)))
// The hub checkout's .env, for Tickets' setup: made from .env.example when
// there's none, then opened in the same editor. Only a file named .env, or
// the one DOMINUS_ENV_FILE names: the page is no place to say which files
// open.
ipcMain.handle('open:env', (_e, path: unknown) => {
  if (!isPath(path) || (basename(path) !== '.env' && path !== envFile())) return 'not a .env'
  const why = envFromExample(path)
  if (why) log.warn('env not copied', { path, err: why })
  return inEditor('--file', path)
})
// A window that shows the file already is brought forward and left as it
// is, unless a line is asked for: then the editor goes there (VS Code reuses
// the window), and the window comes forward after.
async function inEditor(how: '--dir' | '--file', path: string, line = 0): Promise<string> {
  const run = () => runEditor(how, path, line)
  if (!line) return shown(editorTarget(path), run)
  const why = await run()
  return why || shown(editorTarget(path), async () => '')
}
function runEditor(how: '--dir' | '--file', path: string, line: number): Promise<string> {
  return new Promise<string>(resolve => {
    // What it says on stderr is why it didn't open (no such editor, the
    // folder gone).
    const child = spawn(EDITOR, [how, path, ...(line ? ['--line', String(line)] : [])], { stdio: ['ignore', 'ignore', 'pipe'] })
    let said = ''
    child.stderr.setEncoding('utf8')
    child.stderr.on('data', (d: string) => (said += d))
    child.on('error', err => {
      log.warn('editor not opened', { path, err: errorMessage(err) })
      resolve(errorMessage(err))
    })
    child.on('close', code => {
      if (code === 0) return resolve('')
      const why = said.trim().split('\n').at(-1) || `exit ${code}`
      log.warn('editor not opened', { path, exit: code, err: why })
      resolve(why)
    })
  })
}

// What a terminal copies (tmux's OSC 52, Ctrl+Shift+C): text only, and not
// past a megabyte.
ipcMain.on('clipboard:write', (_e, text: unknown) => {
  if (typeof text === 'string' && text.length <= 1_000_000) clipboard.writeText(text)
})

// One app: opened again (the menu, krunner) while it runs, it brings its
// window forward rather than start a second, with its own stream and
// terminals.
const first = app.requestSingleInstanceLock()
if (!first) app.quit()
app.on('second-instance', () => {
  if (!win) return
  if (win.isMinimized()) win.restore()
  win.focus()
})

app.whenReady().then(() => {
  if (!first) return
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
