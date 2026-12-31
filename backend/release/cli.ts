#!/usr/bin/env node
import { spawn, spawnSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import { once } from 'node:events'
import { chmodSync, createReadStream, createWriteStream, existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, readlinkSync, renameSync, rmSync, symlinkSync, unlinkSync } from 'node:fs'
import { join } from 'node:path'
import { Readable } from 'node:stream'
import { pipeline } from 'node:stream/promises'
import { claim, release } from '../agents/lifetime.ts'
import { readProposals } from '../agents/proposals.ts'
import { call, startDominusd } from '../core/api.ts'
import { file } from '../core/contract.ts'
import { rec } from '../core/json.ts'
import { withLockSync } from '../core/lock.ts'
import { errCode, errorMessage, logger } from '../core/log.ts'
import { RUN, bin, claudeBin, currentLink, installRoot } from '../core/paths.ts'
import { alivePid, ofProcess, readCmdline } from '../core/procfs.ts'
import {
  DEV,
  type Latest,
  appCommand,
  currentDir,
  currentName,
  installedReleases,
  isCheckout,
  isNewer,
  isRelease,
  kept,
  latestUrl,
  parseLatest,
  previousRelease,
  readVersion,
  resolveUse,
  toPrune,
  versionDir,
  versionsDir,
} from './layout.ts'
import { dataCommand, layoutIn, moving } from './data.ts'
import { packagesMissing, stagePackages, swapPackages } from './packages.ts'

const log = logger('dominus')
const say = (s: string): void => void process.stdout.write(`${s}\n`)
const fail = (s: string): number => {
  process.stderr.write(`dominus: ${s}\n`)
  return 1
}

const STOP_MS = 5000
export const SEND_MS = 190_000
const CHECK_MS = 30_000
const DOWNLOAD_MS = 10 * 60_000

const root = installRoot()

export const USAGE = `usage: dominus [command]

  (none)            open the app on the version in use; the app says when an update is out
  update            install the newest release, then restart
  restart           restart dominusd and the app (in dev mode, install npm packages
                    whose lockfile changed and rebuild the app first)
  restart --daemon  restart dominusd only
  rollback          go back to the previous installed release
  use <release|dev|x.y.z>
                    run the newest installed release, the checkout, or one version
  install <file>    install a release tarball from disk, as an update would
  version           print the version in use and dominusd’s build
  data              say where your data is; dominus data help lists what else it does`

export async function fetchLatest(url = latestUrl(), timeoutMs = CHECK_MS): Promise<Latest> {
  const res = await fetch(url, { signal: AbortSignal.timeout(timeoutMs), headers: { accept: 'application/json' } })
  if (!res.ok) throw new Error(`${url} answered ${res.status}`)
  const latest = parseLatest(await res.json())
  if (!latest) throw new Error(`${url} isn’t a release description`)
  return latest
}

async function download(url: string, to: string): Promise<void> {
  const res = await fetch(url, { signal: AbortSignal.timeout(DOWNLOAD_MS) })
  if (!res.ok || !res.body) throw new Error(`${url} answered ${res.status}`)
  await pipeline(Readable.fromWeb(res.body as never), createWriteStream(to))
}

async function sha256Of(path: string): Promise<string> {
  const hash = createHash('sha256')
  await pipeline(createReadStream(path), hash)
  return hash.digest('hex')
}

export function unpack(tarball: string, at = root): string {
  mkdirSync(versionsDir(at), { recursive: true })
  const into = mkdtempSync(join(versionsDir(at), '.unpack-'))
  const r = spawnSync('tar', ['-xzf', tarball, '-C', into, '--strip-components=1'], { encoding: 'utf8' })
  if (r.status !== 0) {
    rmSync(into, { recursive: true, force: true })
    throw new Error(`tar couldn’t unpack ${tarball}: ${(r.stderr || r.error?.message || `exit ${r.status}`).trim()}`)
  }
  const version = readVersion(into)
  if (!isRelease(version)) {
    rmSync(into, { recursive: true, force: true })
    throw new Error(version ? `${tarball} says its version is ${JSON.stringify(version.slice(0, 40))}: not a Dominus release` : `${tarball} has no VERSION: not a Dominus release`)
  }
  const dest = versionDir(at, version)
  if (existsSync(dest)) renameSync(dest, `${dest}.replaced-${Date.now()}`)
  renameSync(into, dest)
  chmodSync(dest, 0o755)
  log.info('version unpacked', { id: version, path: dest })
  return version
}

export function pointCurrent(name: string, at = root): void {
  const link = currentLink(at)
  const next = `${link}.new`
  try {
    unlinkSync(next)
  } catch (err) {
    if (errCode(err) !== 'ENOENT') throw err
  }
  symlinkSync(join('versions', name), next)
  renameSync(next, link)
  log.info('current moved', { id: name })
}

function refreshPlugins(): void {
  const claude = claudeBin()
  const steps = [
    ['plugin', 'marketplace', 'add', currentLink(root)],
    ['plugin', 'update', 'dominus@dominus', '--scope', 'user'],
    ['plugin', 'update', 'diagram-pane@dominus', '--scope', 'user'],
  ]
  for (const args of steps) {
    const t0 = Date.now()
    const r = spawnSync(claude, args, { encoding: 'utf8', timeout: 120_000 })
    if (r.status === 0) {
      log.info('plugin step ran', { cmd: [claude, ...args], ms: Date.now() - t0 })
      continue
    }
    if (errCode(r.error) === 'ENOENT') {
      log.info('plugins skipped without claude', { cmd: [claude, ...args] })
      return
    }
    const err = (r.stderr || r.error?.message || `exit ${r.status}`).trim()
    log.warn('plugin step failed', { cmd: [claude, ...args], exit: r.status, err, ms: Date.now() - t0 })
    say(`  couldn’t run claude ${args.join(' ')}: ${err}. Run it yourself, then /reload-plugins.`)
  }
}

function pidIn(path: string): number {
  try {
    return Number(readFileSync(path, 'utf8').trim()) || 0
  } catch (err) {
    if (errCode(err) !== 'ENOENT') log.warn('pid file unreadable', { path, err: errorMessage(err) })
    return 0
  }
}

const sleep = (ms: number) => new Promise(r => setTimeout(r, ms))

export const StopResult = { None: 'none', Stopped: 'stopped', Killed: 'killed' } as const
export type StopResult = (typeof StopResult)[keyof typeof StopResult]
function killed(pid: number): boolean {
  try {
    process.kill(pid, 'SIGKILL')
    return true
  } catch (err) {
    if (errCode(err) !== 'ESRCH') throw err
    log.debug('process already gone', { pid })
    return false
  }
}

type Busy = { is: (pid: number) => boolean; waitMs: number; say: () => void }
export async function stopFrom(pidFile: string, isIt: (cmdline: string) => boolean, name: string, waitMs = STOP_MS, busy?: Busy): Promise<StopResult> {
  const pid = pidIn(pidFile)
  if (!pid || !alivePid(pid)) return 'none'
  let cmdline = ''
  try {
    cmdline = readCmdline(pid)
  } catch (err) {
    if (errCode(err) === 'ENOENT') return 'none'
    throw err
  }
  if (!isIt(cmdline)) {
    log.warn('pid file names another process', { id: name, pid, cmd: cmdline.slice(0, 200) })
    return 'none'
  }
  process.kill(pid, 'SIGTERM')
  const started = Date.now()
  let limit = waitMs
  while (alivePid(pid)) {
    if (Date.now() - started >= limit) {
      if (!busy || limit >= busy.waitMs || !busy.is(pid)) {
        if (!killed(pid)) break
        log.warn('process killed', { id: name, pid, ms: limit })
        return 'killed'
      }
      limit = busy.waitMs
      log.info('process still busy', { id: name, pid, ms: limit })
      busy.say()
    }
    await sleep(100)
  }
  log.info('process stopped', { id: name, pid, ms: Date.now() - started })
  return 'stopped'
}

const isDominusd = (cmdline: string): boolean => cmdline.includes('daemon/dominusd.ts')
const isApp = (cmdline: string): boolean => /electron/.test(cmdline)

const isSending = (pid: number): boolean => pidIn(file('dominusdPid')) !== pid || pidIn(join(RUN, 'dominusd.sending')) === pid || readProposals().some(p => 'running' in p && rec(p.running).pid === pid)
const stopDominusd = (): Promise<StopResult> =>
  stopFrom(file('dominusdPid'), isDominusd, 'dominusd', STOP_MS, {
    is: isSending,
    waitMs: SEND_MS,
    say: () => say('  dominusd is still finishing something, such as a push you approved. Waiting for it, up to 3 minutes.'),
  })

function startDaemon(dir: string | null): void {
  const path = dir ? join(dir, 'backend', 'bin', 'dominusd') : bin('dominusd')
  if (!existsSync(path)) {
    log.error('dominusd missing', { path })
    say(`  dominusd: not started (${path} is missing)`)
    return
  }
  startDominusd(path)
  say('  dominusd: started')
}

function outliveTerminal(): void {
  process.on('SIGHUP', () => log.info('terminal closed, carrying on', { pid: process.pid }))
  for (const out of [process.stdout, process.stderr]) out.on('error', err => log.debug('output not shown', { err: errorMessage(err) }))
}

async function rebuildApp(dir: string): Promise<boolean> {
  const desktop = join(dir, 'desktop')
  if (!existsSync(join(desktop, 'node_modules'))) {
    say(`  skipped the rebuild: ${desktop}/node_modules is missing (run ./install.sh --desktop)`)
    return false
  }
  say('  rebuilding the desktop app from the checkout')
  const t0 = Date.now()
  const child = spawn(process.execPath, ['build.mjs'], { cwd: desktop, detached: true, stdio: ['ignore', 'pipe', 'pipe'] })
  let err = ''
  child.stdout.on('data', (d: Buffer) => void process.stdout.write(d))
  child.stderr.on('data', (d: Buffer) => {
    err = `${err}${d}`.slice(-2000)
    process.stderr.write(d)
  })
  const [exit] = await once(child, 'close')
  const ok = exit === 0
  log.info('desktop rebuilt', { ok, exit, ms: Date.now() - t0, ...(ok ? {} : { err }) })
  return ok
}

export function startApp(dir = currentDir(root)): string {
  if (!dir) return 'nothing is installed: run the installer first'
  const { cmd, args } = appCommand(dir)
  if (!existsSync(cmd)) return `the desktop app isn’t installed (${cmd} is missing)`
  const env: NodeJS.ProcessEnv = { ...process.env, DOMINUS_REPO: currentLink(root) }
  if (isCheckout(dir)) env.DOMINUS_DEV = '1'
  else delete env.DOMINUS_DEV
  const child = spawn(cmd, args, { detached: true, stdio: 'ignore', env })
  child.on('error', err => log.error('app not started', { cmd: [cmd, ...args], err: errorMessage(err) }))
  child.unref()
  log.info('app started', { cmd: [cmd, ...args] })
  return ''
}

type Restart = { daemonOnly?: boolean; wasRunning?: boolean; once?: () => void }

export async function restart({ daemonOnly = false, wasRunning: ran = false, once: stoppedAll = () => {} }: Restart = {}): Promise<number> {
  const dir = currentDir(root)
  const staged = dir && isCheckout(dir) && (!daemonOnly || packagesMissing(dir).length) ? stagePackages(dir, say) : []
  outliveTerminal()
  const daemon = await stopDominusd()
  const wasRunning = ran || daemon !== StopResult.None
  if (!ran) say(`  dominusd: ${wasRunning ? daemon : 'not running'}`)
  if (daemonOnly) {
    swapPackages(staged, say)
    if (wasRunning) startDaemon(dir)
    return 0
  }
  const app = await stopFrom(file('desktopPid'), isApp, 'desktop')
  if (app !== StopResult.None) say(`  desktop app: ${app}`)
  stoppedAll()
  if (dir && isCheckout(dir)) {
    swapPackages(staged, say)
    await rebuildApp(dir)
  }
  const why = startApp(dir)
  say(`  desktop app: ${why || 'started'}`)
  if (why && wasRunning) startDaemon(dir)
  return 0
}

function inUse(dir: string): boolean {
  for (const pid of readdirSync('/proc')) {
    if (!/^\d+$/.test(pid) || Number(pid) === process.pid) continue
    try {
      if (readlinkSync(`/proc/${pid}/exe`).startsWith(`${dir}/`)) return true
      if (readCmdline(pid).includes(`${dir}/`)) return true
    } catch (err) {
      if (errCode(err) !== 'ENOENT' && errCode(err) !== 'EACCES' && errCode(err) !== 'ESRCH') throw err
    }
  }
  return false
}

export function prune(): void {
  const releases = installedReleases(root)
  const current = currentName(root) ?? ''
  const keep = kept(releases, current)
  let names: string[] = []
  try {
    names = readdirSync(versionsDir(root))
  } catch (err) {
    if (errCode(err) === 'ENOENT') return
    throw err
  }
  for (const name of toPrune(names, keep)) {
    const dir = versionDir(root, name)
    if (inUse(dir)) {
      log.info('version kept in use', { id: name })
      continue
    }
    rmSync(dir, { recursive: true, force: true })
    log.info('version removed', { id: name })
  }
}

const UPDATING = join(root, 'update.pid')
const LOCK_STALE_MS = 10_000
const isUpdating = (pid: number): boolean => pid !== process.pid && alivePid(pid) && (ofProcess(pid, p => readCmdline(p))?.includes('release/cli.ts') ?? false)

async function alone(run: () => Promise<number>, { isInstall = false } = {}): Promise<number> {
  if (isInstall) mkdirSync(versionsDir(root), { recursive: true })
  else if (!existsSync(versionsDir(root))) return run()
  if (!withLockSync(`${UPDATING}.lock`, { staleMs: LOCK_STALE_MS, log }, () => claim(UPDATING, process.pid, isUpdating))) {
    log.warn('another update is running', { id: pidIn(UPDATING) })
    return fail('another command is already updating Dominus or switching its version. Wait for it to finish, then try again.')
  }
  try {
    return await run()
  } finally {
    release(UPDATING, process.pid)
  }
}

async function switchTo(name: string): Promise<number> {
  const wrote = await writeBackFor(versionDir(root, name))
  pointCurrent(name)
  refreshPlugins()
  const code = await restart(wrote)
  prune()
  return code
}

async function writeBackFor(dir: string): Promise<Restart> {
  const { isInDatabase, holdData, layoutOfData, writeBackToFiles } = await moving()
  if (!isInDatabase() || layoutIn(dir) >= layoutOfData()) return {}
  say('  this version keeps its data in files, so your data is written back to them')
  const letGo = holdData()
  try {
    const wasRunning = (await stopDominusd()) !== StopResult.None
    try {
      const { aside, copies, differences } = writeBackToFiles()
      say(`  done; the database is kept as ${aside}`)
      if (differences) say(`  an older version had changed ${differences} of the records too. The database’s side was written, and the older one is in ${copies}`)
    } catch (err) {
      letGo()
      if (wasRunning) startDaemon(currentDir(root))
      throw new Error(`your data couldn’t be written back, so nothing was switched: ${errorMessage(err)}`)
    }
    return { wasRunning, once: letGo }
  } catch (err) {
    letGo()
    throw err
  }
}

async function whileStopped(work: () => Promise<void>): Promise<void> {
  const { holdData } = await moving()
  const letGo = holdData()
  let wasRunning = false
  try {
    wasRunning = (await stopDominusd()) !== StopResult.None
    await work()
  } finally {
    letGo()
    if (wasRunning) startDaemon(currentDir(root))
  }
}

async function installTarball(tarball: string): Promise<number> {
  const version = unpack(tarball)
  say(`  installed ${version}`)
  return switchTo(version)
}

async function update({ quiet = false } = {}): Promise<number> {
  if (currentName(root) === DEV) return fail('this install runs from a checkout (dev mode): git pull there instead, or dominus use release')
  const now = readVersion(currentDir(root) ?? '')
  let latest: Latest
  try {
    latest = await fetchLatest()
  } catch (err) {
    log.warn('update check failed', { err: errorMessage(err) })
    return fail(`couldn’t check for an update: ${errorMessage(err)}`)
  }
  if (!isNewer(latest.version, now)) {
    if (!quiet) say(`Dominus ${now} is the newest release.`)
    return 0
  }
  say(`Updating Dominus ${now || '(none)'} -> ${latest.version}`)
  const t0 = Date.now()
  mkdirSync(versionsDir(root), { recursive: true })
  const tarball = join(versionsDir(root), `.download-${latest.version}.tar.gz`)
  try {
    await download(latest.url, tarball)
    const sum = await sha256Of(tarball)
    if (sum !== latest.sha256) throw new Error(`the download’s sha256 is ${sum}, not ${latest.sha256}: nothing was changed`)
    const version = unpack(tarball)
    log.info('update downloaded', { id: version, ms: Date.now() - t0 })
    return await switchTo(version)
  } catch (err) {
    log.error('update failed', { id: latest.version, err: errorMessage(err), ms: Date.now() - t0 })
    return fail(errorMessage(err))
  } finally {
    rmSync(tarball, { force: true })
  }
}

function open(): number {
  const why = startApp()
  return why ? fail(why) : 0
}

async function use(want: string | undefined): Promise<number> {
  if (!want) return fail('use what? dominus use release, dominus use dev, or dominus use <version>')
  const releases = installedReleases(root)
  const name = resolveUse(want, releases)
  if (!name) return fail(want === 'release' ? 'no release is installed: run dominus update' : `${want} isn’t installed (installed: ${releases.join(', ') || 'none'})`)
  if (name === DEV && !existsSync(versionDir(root, DEV))) return fail('no checkout is linked: run ./install.sh in your checkout')
  if (currentName(root) === name) {
    say(`Already on ${name}.`)
    return 0
  }
  say(`Using ${name}`)
  return switchTo(name)
}

async function rollback(): Promise<number> {
  const back = previousRelease(installedReleases(root), currentName(root) ?? '')
  if (!back) return fail('no earlier release is installed')
  say(`Rolling back to ${back}`)
  return switchTo(back)
}

async function version(): Promise<number> {
  const name = currentName(root)
  const dir = currentDir(root)
  say(`in use:   ${name === DEV ? `dev (${dir})` : (readVersion(dir ?? '') || 'nothing installed')}`)
  try {
    const r = await call('GET', '/v1/health', undefined, file('api'), { timeoutMs: 2000 })
    const body = r.body as { build?: string } | undefined
    say(`dominusd: ${r.status === 200 ? (body?.build ?? 'unknown') : `answered ${r.status}`}`)
  } catch (err) {
    say(`dominusd: not running (${errorMessage(err)})`)
  }
  return 0
}

export async function main(argv: string[]): Promise<number> {
  const [cmd, ...rest] = argv
  log.debug('command started', { cmd: argv })
  switch (cmd) {
    case undefined:
    case 'open':
      return open()
    case 'update':
      return alone(update, { isInstall: true })
    case 'restart':
      return restart({ daemonOnly: rest.includes('--daemon') })
    case 'rollback':
      return alone(rollback)
    case 'use':
      return alone(() => use(rest[0]))
    case 'install':
      if (!rest[0]) return fail('install which file? dominus install <dominus-x.y.z-linux-x64.tar.gz>')
      return alone(() => installTarball(rest[0]), { isInstall: true })
    case 'version':
      return version()
    case 'data':
      return dataCommand(rest, say, whileStopped)
    case '-h':
    case '--help':
    case 'help':
      say(USAGE)
      return 0
    default:
      process.stderr.write(`${USAGE}\n`)
      return 2
  }
}

if (import.meta.main) {
  try {
    process.exitCode = await main(process.argv.slice(2))
  } catch (err) {
    log.error('command failed', { cmd: process.argv.slice(2), err: errorMessage(err), stack: err instanceof Error ? err.stack : undefined })
    process.exitCode = fail(errorMessage(err))
  }
}
