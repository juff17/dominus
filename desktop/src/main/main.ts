import { spawn } from 'node:child_process'
import { mkdirSync, readFileSync, unlinkSync, writeFileSync } from 'node:fs'
import { basename, dirname, isAbsolute, join } from 'node:path'
import { pathToFileURL } from 'node:url'
import { BrowserWindow, app, clipboard, ipcMain, shell } from 'electron'
import { envFromExample } from '../../../backend/core/editor.ts'
import { envFile } from '../../../backend/settings/env.ts'
import { file } from '../../../backend/core/contract.ts'
import { errCode, errorMessage, logger } from '../../../backend/core/log.ts'
import { type Backend, type Target, backendOf, defaultAppName, editorTarget, folderTarget, openOrFocus, pageTarget } from '../../../backend/core/windows.ts'
import { call, follow } from './api.ts'
import * as pty from './pty.ts'
import { type Notice, installedPlugin, isDev, runCli, skewStep, watchReleases } from './updates.ts'

const log = logger('desktop')
const HERE = import.meta.dirname

let win: BrowserWindow | null = null
let stop: (() => void) | null = null
let stopReleases: (() => void) | null = null
let notice: Notice | null = null
let restartedDaemon = false
let checkingSkew = false

const PID_FILE = file('desktopPid')

function writePid(): void {
  try {
    mkdirSync(dirname(PID_FILE), { recursive: true })
    writeFileSync(PID_FILE, String(process.pid))
  } catch (err) {
    log.warn('pid file not written', { path: PID_FILE, err: errorMessage(err) })
  }
}

function releasePid(): void {
  try {
    if (Number(readFileSync(PID_FILE, 'utf8')) === process.pid) unlinkSync(PID_FILE)
  } catch (err) {
    if (errCode(err) !== 'ENOENT') log.warn('pid file not removed', { path: PID_FILE, err: errorMessage(err) })
  }
}

function show(n: Notice): void {
  notice = n
  send('app:notice', n)
}

async function checkSkew(): Promise<void> {
  if (checkingSkew) return
  checkingSkew = true
  try {
    const r = await call('GET', '/v1/health')
    const daemon = r.status === 200 ? String((r.body as { build?: unknown }).build ?? '') : ''
    const step = skewStep(app.getVersion(), daemon, restartedDaemon)
    if (step === 'same') {
      const plugin = isDev() ? '' : installedPlugin()
      if (plugin && plugin !== app.getVersion()) {
        log.warn('plugin skew', { id: plugin, app: app.getVersion() })
        show({ kind: 'plugin', app: app.getVersion(), plugin })
      }
      return
    }
    log.warn('version skew', { id: daemon, app: app.getVersion(), step })
    if (step === 'notice') return show({ kind: 'skew', app: app.getVersion(), daemon })
    restartedDaemon = true
    await runCli(['restart', '--daemon'], { wait: true })
  } catch (err) {
    log.warn('skew check failed', { err: errorMessage(err) })
  } finally {
    checkingSkew = false
  }
}

function createWindow(): void {
  win = new BrowserWindow({
    width: 1440,
    height: 900,
    minWidth: 960,
    minHeight: 600,
    backgroundColor: '#101212',
    title: 'Dominus',
    autoHideMenuBar: true,
    frame: false,
    webPreferences: { preload: join(HERE, 'preload.cjs'), contextIsolation: true, nodeIntegration: false, sandbox: true },
  })
  win.on('closed', () => {
    win = null
  })
  win.on('maximize', () => send('win:maximized', true))
  win.on('unmaximize', () => send('win:maximized', false))
  win.webContents.setWindowOpenHandler(({ url }) => {
    if (/^https?:/.test(url)) void openUrl(url)
    return { action: 'deny' }
  })
  const own = pathToFileURL(join(HERE, 'index.html')).href
  win.webContents.on('will-navigate', (e, url) => {
    if (url.split('#')[0] === own) return
    e.preventDefault()
    if (/^https?:/.test(url)) void openUrl(url)
  })
  win.webContents.on('did-start-loading', () => pty.closeAll())
  win.webContents.on('render-process-gone', () => pty.closeAll())
  void win.loadFile(join(HERE, 'index.html'))
}

const send = (channel: string, ...args: unknown[]) => {
  if (win && !win.isDestroyed()) win.webContents.send(channel, ...args)
}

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

let windows: Promise<Backend | null> | null = null
const backend = (): Promise<Backend | null> => {
  windows ??= backendOf().then(b => {
    log.info('window backend', { name: b?.name ?? 'none' })
    return b
  })
  return windows
}
const shown = async (target: Target, open: () => Promise<string>): Promise<string> => openOrFocus(target, open, { backend: await backend(), log })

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
const EDITOR = join(process.env.DOMINUS_REPO ?? join(HERE, '..', '..'), 'backend', 'bin', 'dominus-editor')
ipcMain.handle('open:editor', (_e, path: unknown) => (!isPath(path) ? 'not a path' : inEditor('--dir', path)))
ipcMain.handle('open:file', (_e, path: unknown, line: unknown) => (!isPath(path) ? 'not a path' : inEditor('--file', path, Number.isInteger(line) && (line as number) > 0 ? (line as number) : 0)))
ipcMain.handle('open:env', (_e, path: unknown) => {
  if (!isPath(path) || (basename(path) !== '.env' && path !== envFile())) return 'not a .env'
  const why = envFromExample(path)
  if (why) log.warn('env not copied', { path, err: why })
  return inEditor('--file', path)
})
async function inEditor(how: '--dir' | '--file', path: string, line = 0): Promise<string> {
  const run = () => runEditor(how, path, line)
  if (!line) return shown(editorTarget(path), run)
  const why = await run()
  return why || shown(editorTarget(path), async () => '')
}
function runEditor(how: '--dir' | '--file', path: string, line: number): Promise<string> {
  return new Promise<string>(resolve => {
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

ipcMain.handle('app:notice', () => notice)
ipcMain.handle('app:update', () => runCli(['update']))
ipcMain.handle('app:restart', () => runCli(['restart']))

ipcMain.on('clipboard:write', (_e, text: unknown) => {
  if (typeof text === 'string' && text.length <= 1_000_000) clipboard.writeText(text)
})

const first = app.requestSingleInstanceLock()
if (!first) app.quit()
app.on('second-instance', () => {
  if (!win) return
  if (win.isMinimized()) win.restore()
  win.focus()
})

app.whenReady().then(() => {
  if (!first) return
  log.info('desktop started', { pid: process.pid, id: app.getVersion() })
  writePid()
  stop = follow(ev => {
    send('api:event', ev)
    if (ev.type === 'connection' && (ev.data as { isUp?: boolean } | undefined)?.isUp) void checkSkew()
  })
  stopReleases = watchReleases(app.getVersion(), show)
  createWindow()
})

app.on('will-quit', releasePid)
process.on('SIGTERM', () => app.quit())

app.on('window-all-closed', () => {
  stop?.()
  stopReleases?.()
  pty.closeAll()
  log.info('desktop stopped', {})
  app.quit()
})
