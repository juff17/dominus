import { existsSync, mkdirSync, readFileSync, unlinkSync, writeFileSync } from 'node:fs'
import { dirname, isAbsolute, join } from 'node:path'
import { pathToFileURL } from 'node:url'
import { BrowserWindow, ClipboardItem, type IpcMainEvent, type IpcMainInvokeEvent, Menu, Tray, app, clipboard, ipcMain, nativeImage, powerMonitor, session, shell } from 'electron'
import { file } from '../../../backend/core/contract.ts'
import { rec, str } from '../../../backend/core/json.ts'
import { API_NUMBER, buildVersion, codeBuild } from '../../../backend/core/build.ts'
import { ICON_COLORS, P } from '../palette.ts'
import { errCode, errorMessage, logger } from '../../../backend/core/log.ts'
import { type Backend, type Target, backendOf, defaultApp, editorTarget, folderTarget, openOrFocus, pageTarget, startFailure } from '../../../backend/core/windows.ts'
import { callOlder } from '../older/calls.ts'
import { isFromOlder } from '../older/state.ts'
import { type Place, editorPlan, launch } from '../../../backend/settings/editor.ts'
import { load } from '../../../backend/settings/settings.ts'
import { isCheckout, isNewer } from '../../../backend/release/layout.ts'
import { iconPixels } from '../gear.ts'
import { call, follow } from './api.ts'
import * as pty from './pty.ts'
import * as logs from './logs.ts'
import { MENU } from './menu.ts'
import { isMicAllowed } from './permissions.ts'
import { loadReleaseNotes } from './releasenotes.ts'
import { terminalHolds, typeRelay } from './holds.ts'
import { hasTrayHost, trayHolder } from './tray.ts'
import { waitingWatch } from './waiting.ts'
import { windowList } from './windows.ts'
import { type Skew, SkewWhy, allWell, noticeBoard, showMet } from './notices.ts'
import { Meeting, meet } from './meeting.ts'
import { watchConnection } from './connection.ts'
import { installedPlugin, isDev, oneAtATime, repo, runCli, watchReleases } from './updates.ts'

const log = logger('desktop')
const HERE = import.meta.dirname

let stop: (() => void) | null = null
let releases: ReturnType<typeof watchReleases> | null = null
let hasReplaced = false
let isBackendOlder = false
let checking: NodeJS.Timeout | undefined
const CHECK_STATE_MS = 5 * 60_000
const CHECK_CODE_MS = 30_000
const RECHECK_MS = 5000
const SHOW_FINISHING_MS = 1000
const REPLACE_MS = 5 * 60_000
const RESTART_MS = 20 * 60_000
const REFUSED = 503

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

const notices = noticeBoard(n => windows.send('app:notices', n))

function checkPlugin(): void {
  const plugin = isDev() ? '' : installedPlugin()
  if (!plugin) return
  if (plugin === app.getVersion()) {
    notices.settle('plugin')
    return
  }
  log.warn('plugin skew', { id: plugin, app: app.getVersion() })
  showMet(notices, { kind: 'plugin', app: app.getVersion(), plugin }, connection.isSteady())
}

const startedOn = codeBuild(repo())
const inUseNow = (): string => (isCheckout(repo()) ? codeBuild(repo()) : buildVersion(repo()))
let seenInUse = inUseNow()
let isRestarting = false
let recheck: NodeJS.Timeout | undefined
let watchingCode: NodeJS.Timeout | undefined

const skew = (why: SkewWhy, daemon = ''): Skew => ({ kind: 'skew', why, app: app.getVersion(), daemon })
const warnOf = (why: SkewWhy, daemon = ''): void => notices.show(skew(why, daemon))
const isShown = (why: SkewWhy): boolean => {
  const { warning } = notices.now()
  return warning?.kind === 'skew' && warning.why === why
}

const connection = watchConnection({
  showDown: () => {
    log.error('dominusd down', {})
    warnOf(SkewWhy.Down)
  },
  settled: () => {
    if (isShown(SkewWhy.Down)) void checkVersions()
  },
})

async function runRestart(args: string[], limitMs: number): Promise<number | null> {
  isRestarting = true
  const slow = setTimeout(() => {
    if (connection.isUp()) warnOf(SkewWhy.Finishing)
  }, SHOW_FINISHING_MS)
  try {
    return await runCli(args, { wait: true, detached: true, limitMs })
  } finally {
    clearTimeout(slow)
    isRestarting = false
  }
}

function checkAgain(): void {
  clearTimeout(recheck)
  if (connection.isUp()) recheck = setTimeout(() => void checkVersions(), RECHECK_MS)
}

const checkVersions = oneAtATime(async () => {
  if (isRestarting) return
  try {
    const r = await call('GET', '/v1/health')
    const said = rec(r.status === 200 ? r.body : {})
    const daemon = str(said.build)
    const inUse = buildVersion(repo())
    const here = { build: app.getVersion(), api: API_NUMBER, inUse, isCheckout: isCheckout(repo()), code: codeBuild(repo()), startedOn, hasReplaced }
    const meeting = meet(here, { build: daemon, api: Number(said.version), code: typeof said.code === 'string' ? said.code : undefined })
    log.debug('versions checked', { id: daemon, app: app.getVersion(), inUse, step: meeting })
    if (!daemon) {
      checkAgain()
      checkPlugin()
      return
    }
    if (meeting === Meeting.Same) return allWell(notices, { isSteady: connection.isSteady(), oldBuild: process.env.DOMINUS_OLD_BUILD === '1' ? skew(SkewWhy.OldBuild) : null, checkPlugin })
    log.warn('version skew', { id: daemon, app: app.getVersion(), inUse, step: meeting })
    if (meeting !== Meeting.Replace) return showMet(notices, skew(meeting, meeting === Meeting.Newer && !isNewer(daemon, app.getVersion()) ? inUse : daemon), connection.isSteady())
    hasReplaced = true
    const exit = await runRestart(['restart', '--daemon', '--by-app'], REPLACE_MS)
    if (exit !== 0) return warnOf(connection.isUp() ? SkewWhy.Differs : SkewWhy.Down, daemon)
    if (isShown(SkewWhy.Finishing)) notices.settle('skew')
  } catch (err) {
    log.warn('version check failed', { err: errorMessage(err) })
    checkAgain()
  }
})

function checkCode(): void {
  const now = inUseNow()
  if (!now || now === seenInUse || notices.now().update?.isInstalling) return
  seenInUse = now
  void checkVersions()
}

function heardFrom({ isUp, err, status }: { isUp?: boolean; err?: string; status?: number }): void {
  if (isUp) {
    connection.up()
    void checkVersions()
  } else if (status === REFUSED) {
    connection.refused()
    warnOf(SkewWhy.Refused, err)
  } else connection.dropped()
}

async function restartAll(): Promise<number | null> {
  const exit = await runRestart(['restart'], RESTART_MS)
  if (isShown(SkewWhy.Finishing)) notices.settle('skew')
  void checkVersions()
  return exit
}

const MAIN = { width: 1440, height: 900, minWidth: 960, minHeight: 540 }
const POPOUT = { width: 900, height: 640, minWidth: 420, minHeight: 300 }

function createWindow({ hash, isPopout }: { hash?: string; isPopout: boolean }): BrowserWindow {
  const win = new BrowserWindow({
    ...(isPopout ? POPOUT : MAIN),
    backgroundColor: P.well,
    title: 'Dominus',
    autoHideMenuBar: true,
    frame: false,
    webPreferences: { preload: join(HERE, 'preload.cjs'), contextIsolation: true, nodeIntegration: false, sandbox: true },
  })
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
  win.loadFile(join(HERE, 'index.html'), { hash: hash ?? load()['general.homePage'] }).catch(err => log.warn('window not loaded', { address: hash ?? '', err: errorMessage(err) }))
  return win
}

const windows = windowList({
  create: createWindow,
  onChange: open => windows.send('win:list', open),
  onGone: (owner, id) => {
    pty.closeOwned(owner)
    logs.closeOwned(owner)
    holds.dropAll(id)
    relay.gone(id)
  },
  onMainOpened: () => {
    notices.forgetDismissed()
    void releases?.check()
  },
  log,
})
const holds = terminalHolds(holders => windows.send('terminals:holders', holders))
const relay = typeRelay()
const asker = (e: IpcMainEvent | IpcMainInvokeEvent): BrowserWindow | null => BrowserWindow.fromWebContents(e.sender)

function guardPermissions(): void {
  const own = pathToFileURL(join(HERE, 'index.html')).href
  const isOn = () => load()['dictation.on']
  const isOurs = (contents: Electron.WebContents | null) => contents !== null && BrowserWindow.fromWebContents(contents) !== null
  session.defaultSession.setPermissionRequestHandler((contents, permission, answer, details) => {
    const kinds = 'mediaTypes' in details ? details.mediaTypes : undefined
    const ok = isOurs(contents) && isMicAllowed({ permission, url: details.requestingUrl, isMainFrame: details.isMainFrame, kinds, own, isOn: isOn() })
    log.info('permission asked', { id: permission, ok })
    answer(ok)
  })
  session.defaultSession.setPermissionCheckHandler((contents, permission, _origin, details) => isOurs(contents) && isMicAllowed({ permission, url: details.requestingUrl ?? '', isMainFrame: details.isMainFrame, kinds: details.mediaType ? [details.mediaType] : undefined, own, isOn: isOn() }))
}

ipcMain.on('win:minimize', e => asker(e)?.minimize())
ipcMain.on('hub:widgetFailed', (_e, type: unknown, id: unknown, err: unknown, stack: unknown) => log.error('hub widget stopped', { id: str(id).slice(0, 40), type: str(type).slice(0, 40), err: str(err).slice(0, 500), stack: str(stack).slice(0, 4000) }))
ipcMain.on('diagrams:notReady', (_e, err: unknown) => log.warn('drawing library not loaded ahead', { err: str(err).slice(0, 500) }))
ipcMain.on('state:unread', (_e, status: unknown) => log.warn('whole state not read', { status: Number(status) || 0 }))
ipcMain.on('state:differed', (_e, seq: unknown, parts: unknown) => log.error('state differed from the backend', { seq: Number(seq) || 0, parts: Array.isArray(parts) ? parts.map(str).slice(0, 20) : [] }))
ipcMain.on('win:maximize', e => {
  const win = asker(e)
  if (!win) return
  if (win.isMaximized()) win.unmaximize()
  else win.maximize()
})
ipcMain.on('win:close', e => windows.leave(asker(e)?.id ?? 0))
ipcMain.handle('win:isMaximized', e => asker(e)?.isMaximized() ?? false)
ipcMain.handle('win:popOut', (_e, address: unknown) => windows.openPopout(address))
ipcMain.handle('win:list', () => windows.list())
ipcMain.handle('win:me', e => asker(e)?.id ?? 0)
ipcMain.on('win:show', (_e, id: unknown) => void windows.show(id))
ipcMain.on('win:unsaved', (e, isUnsaved: unknown) => windows.markUnsaved(asker(e)?.id ?? 0, isUnsaved === true))
ipcMain.handle('win:hasUnsavedBeside', e => windows.hasUnsavedBeside(asker(e)?.id ?? 0))
ipcMain.on('win:closePopout', (_e, id: unknown) => windows.closePopout(id))
ipcMain.on('win:showMain', (_e, route: unknown) => void windows.openMain(route))
ipcMain.on('win:at', (e, tab: unknown, agentId: unknown) => windows.moveTo(asker(e)?.id ?? 0, tab, agentId))

ipcMain.handle('terminals:holders', () => holds.list())
ipcMain.on('terminals:take', (e, agentId: unknown, isShown: unknown, isForced: unknown) => {
  const win = asker(e)
  if (win && typeof agentId === 'string') holds.take(win.id, { agentId, isShown: isShown === true, isForced: isForced === true })
})
ipcMain.on('terminals:drop', (e, agentId: unknown) => {
  const win = asker(e)
  if (win && typeof agentId === 'string') holds.drop(win.id, agentId)
})
ipcMain.handle('terminals:type', (_e, agentId: unknown, text: unknown, isSent: unknown) => {
  if (typeof agentId !== 'string' || typeof text !== 'string') return 'not text'
  const holder = holds.holder(agentId)
  const win = holder === undefined ? null : BrowserWindow.fromId(holder)
  if (!win) return 'it has no terminal open'
  return relay.ask(win.id, req => win.webContents.send('terminals:typeHere', req, agentId, text, isSent === true))
})
ipcMain.on('terminals:typed', (e, req: unknown, why: unknown) => {
  const win = asker(e)
  if (win && typeof req === 'number' && typeof why === 'string') relay.answer(win.id, req, why)
})

const NOT_A_REQUEST = { status: 0, type: '', body: { title: 'not a request' } }
ipcMain.handle('api:call', async (_e, method: unknown, path: unknown, body?: unknown, key?: unknown) => {
  if (typeof method !== 'string' || typeof path !== 'string') return NOT_A_REQUEST
  const t0 = Date.now()
  try {
    const ask = (a: { method: string; path: string; body?: unknown }) => call(a.method, a.path, a.body, undefined, typeof key === 'string' ? key : undefined)
    const r = await (isBackendOlder ? callOlder({ method, path, body }, ask) : ask({ method, path, body }))
    log.debug('api called', { cmd: [method, path], status: r.status, ms: Date.now() - t0 })
    return r
  } catch (e) {
    log.warn('api call failed', { cmd: [method, path], err: errorMessage(e), ms: Date.now() - t0 })
    return { status: 0, type: '', body: { title: errorMessage(e) } }
  }
})

ipcMain.handle('api:upload', async (_e, path: unknown, bytes: unknown, type: unknown) => {
  if (typeof path !== 'string' || !(bytes instanceof Uint8Array) || typeof type !== 'string') return NOT_A_REQUEST
  try {
    return await call('POST', path, undefined, { bytes, type })
  } catch (e) {
    log.warn('upload failed', { path, err: errorMessage(e) })
    return { status: 0, type: '', body: { title: errorMessage(e) } }
  }
})

const isSize = (cols: unknown, rows: unknown): boolean => Number.isInteger(cols) && Number.isInteger(rows)
ipcMain.handle('pty:open', (e, id: unknown, argv: unknown, cwd: unknown, cols: unknown, rows: unknown) => {
  if (typeof id !== 'string' || !Array.isArray(argv) || !argv.every(a => typeof a === 'string') || typeof cwd !== 'string' || !isSize(cols, rows)) throw new Error('not a terminal')
  const sender = e.sender
  pty.open(sender.id, id, argv, cwd, cols as number, rows as number, {
    data: (tid, text) => !sender.isDestroyed() && sender.send('pty:data', tid, text),
    exit: (tid, code) => !sender.isDestroyed() && sender.send('pty:exit', tid, code),
  })
})
ipcMain.on('pty:write', (e, id: unknown, data: unknown) => typeof id === 'string' && typeof data === 'string' && pty.write(e.sender.id, id, data))
ipcMain.on('pty:resize', (e, id: unknown, cols: unknown, rows: unknown) => typeof id === 'string' && isSize(cols, rows) && pty.resize(e.sender.id, id, cols as number, rows as number))
ipcMain.on('pty:close', (e, id: unknown) => typeof id === 'string' && pty.close(e.sender.id, id))

ipcMain.on('logs:open', (e, id: unknown, place: unknown) => {
  const sender = e.sender
  if (typeof id === 'string' && typeof place === 'string') logs.open(sender.id, id, place, ev => !sender.isDestroyed() && sender.send('logs:event', id, ev))
})
ipcMain.on('logs:close', (e, id: unknown) => typeof id === 'string' && logs.close(e.sender.id, id))

let desktop: Promise<Backend | null> | null = null
const backend = (): Promise<Backend | null> => {
  desktop ??= backendOf().then(b => {
    log.info('window backend', { name: b?.name ?? 'none' })
    return b
  })
  return desktop
}
const shown = async (target: Target, open: () => Promise<string>, failed?: () => Promise<string>): Promise<string> => openOrFocus(target, open, { backend: await backend(), log, failed })

const isPath = (p: unknown): p is string => typeof p === 'string' && isAbsolute(p)
ipcMain.handle('open:path', async (_e, path: unknown) => {
  if (!isPath(path)) return 'not a path'
  const why = await shown(folderTarget(path, (await defaultApp('inode/directory')).name), () => shell.openPath(path))
  if (why) log.warn('folder not opened', { path, err: why })
  return why
})
ipcMain.handle('open:reveal', async (_e, path: unknown) => {
  if (!isPath(path)) return 'not a path'
  if (!existsSync(path)) {
    log.warn('file not shown in its folder', { path, err: 'missing' })
    return 'That file is gone.'
  }
  shell.showItemInFolder(path)
  log.info('file shown in its folder', { path })
  return shown(folderTarget(dirname(path), (await defaultApp('inode/directory')).name), async () => '')
})
async function openUrl(url: string): Promise<string> {
  const browser = await defaultApp('x-scheme-handler/https')
  const since = Date.now()
  const open = async () => {
    try {
      await shell.openExternal(url)
      return ''
    } catch (err) {
      log.warn('link not opened', { url, err: errorMessage(err) })
      return errorMessage(err)
    }
  }
  const failed = async () => {
    const err = await startFailure(browser.id, since)
    if (!err) return ''
    log.error('browser not started', { url, id: browser.id, err })
    return `${browser.name || 'Your browser'} couldn’t start, so the link didn’t open.`
  }
  return shown(pageTarget(url, browser.name), open, failed)
}
ipcMain.handle('open:url', (_e, url: unknown) => (typeof url === 'string' && /^https?:/.test(url) ? openUrl(url) : 'not a web link'))
ipcMain.handle('open:editor', (_e, path: unknown) => (!isPath(path) ? 'not a path' : inEditor({ dir: path })))
ipcMain.handle('open:file', (_e, path: unknown, line: unknown) => (!isPath(path) ? 'not a path' : inEditor({ file: path, line: Number.isInteger(line) && (line as number) > 0 ? (line as number) : 0 })))
async function inEditor(place: Place): Promise<string> {
  const plan = await editorPlan(place, load())
  if ('problem' in plan) {
    log.warn('editor not opened', { place, err: plan.problem })
    return plan.problem
  }
  const run = async () => {
    const why = await launch(plan)
    if (why) log.warn('editor not opened', { cmd: [plan.cmd, ...plan.args], err: why })
    else log.info('editor opened', { cmd: [plan.cmd, ...plan.args] })
    return why
  }
  if (!plan.titles.length) return run()
  const target = editorTarget(plan.target, plan.titles)
  if (!('line' in place && place.line)) return shown(target, run)
  return (await run()) || shown(target, async () => '')
}

ipcMain.handle('app:notices', () => notices.now())
ipcMain.handle('app:releaseNotes', () => loadReleaseNotes(app.getVersion(), notices.now().update?.version))
ipcMain.handle('app:update', () => notices.install(() => runCli(['update'], { wait: true, detached: true })))
ipcMain.on('app:dismissUpdate', () => {
  log.info('update dismissed', { id: notices.now().update?.version ?? '' })
  notices.dismissUpdate()
})
ipcMain.handle('app:restart', restartAll)

ipcMain.on('clipboard:write', async (_e, text: unknown) => {
  if (typeof text !== 'string' || text.length > 1_000_000) return
  try {
    await clipboard.writeText(text)
  } catch (err) {
    log.error('text not copied', { chars: text.length, err: errorMessage(err) })
  }
})

const MAX_IMAGE_BYTES = 64 * 1024 * 1024
ipcMain.handle('clipboard:image', async (_e, png: unknown) => {
  if (!(png instanceof Uint8Array) || png.length > MAX_IMAGE_BYTES) return 'not a picture'
  try {
    await clipboard.write([new ClipboardItem({ 'image/png': new Blob([new Uint8Array(png)], { type: 'image/png' }) })])
    log.info('picture copied', { bytes: png.length })
    return ''
  } catch (err) {
    log.warn('picture not copied', { err: errorMessage(err) })
    return errorMessage(err)
  }
})

const trayImage = (isMarked: boolean): Electron.NativeImage => {
  const { bgra, size } = iconPixels({ ...ICON_COLORS, ...(isMarked ? { dot: P.orange } : {}) })
  return nativeImage.createFromBitmap(Buffer.from(bgra), { width: size, height: size })
}
const isWaiting = waitingWatch()
const tray = trayHolder({
  make: () => {
    const icon = new Tray(trayImage(false))
    icon.setToolTip('Dominus')
    icon.setContextMenu(
      Menu.buildFromTemplate([
        { label: 'Open Dominus', click: () => windows.bringMain() },
        { type: 'separator' },
        { label: 'Quit Dominus', click: () => app.quit() },
      ]),
    )
    icon.on('click', () => windows.bringMain())
    return { destroy: () => icon.destroy(), mark: isMarked => icon.setImage(trayImage(isMarked)) }
  },
  isOn: () => load()['general.tray'],
  hasHost: hasTrayHost,
  log,
})

Menu.setApplicationMenu(Menu.buildFromTemplate(MENU))
app.commandLine.appendSwitch('enable-prefer-compositing-to-lcd-text')

const first = app.requestSingleInstanceLock()
if (!first) app.quit()
app.on('second-instance', () => {
  if (app.isReady()) void windows.openMain()
})

app.whenReady().then(() => {
  if (!first) return
  log.info('desktop started', { pid: process.pid, id: app.getVersion() })
  writePid()
  powerMonitor.on('shutdown', () => windows.quit())
  stop = follow(ev => {
    if (ev.type === 'snapshot') isBackendOlder = isFromOlder(ev.data as object)
    windows.send('api:event', ev)
    tray.mark(isWaiting(ev))
    if (tray.sync() && !windows.list().length) app.quit()
    if (ev.type === 'connection') heardFrom(rec(ev.data))
  }, '/v1/events?changes=true')
  checking = setInterval(() => windows.send('api:event', { type: 'check', data: null }), CHECK_STATE_MS)
  if (isCheckout(repo())) watchingCode = setInterval(checkCode, CHECK_CODE_MS)
  releases = watchReleases(app.getVersion(), notices.show)
  guardPermissions()
  tray.sync()
  void windows.openMain()
}).catch(err => log.error('desktop start failed', { err: errorMessage(err), stack: err instanceof Error ? err.stack : undefined }))

process.on('SIGTERM', () => app.quit())
app.on('before-quit', () => windows.quit())

app.on('browser-window-focus', () => {
  checkCode()
  if (notices.now().warning?.kind === 'plugin' && installedPlugin() === app.getVersion()) notices.settle('plugin')
})

app.on('window-all-closed', async () => {
  const isKept = await tray.keepsRunning()
  if (windows.list().length) return
  if (isKept) log.info('desktop kept in the tray', {})
  else app.quit()
})

app.on('will-quit', () => {
  if (!first) return
  stop?.()
  clearInterval(checking)
  clearInterval(watchingCode)
  clearTimeout(recheck)
  connection.stop()
  releases?.stop()
  pty.closeAll()
  logs.closeAll()
  releasePid()
  log.info('desktop stopped', {})
})
