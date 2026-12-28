#!/usr/bin/env node
import { spawn, spawnSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import { chmodSync, createReadStream, createWriteStream, existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, readlinkSync, renameSync, rmSync, symlinkSync, unlinkSync } from 'node:fs'
import { join } from 'node:path'
import { Readable } from 'node:stream'
import { pipeline } from 'node:stream/promises'
import { call } from '../core/api.ts'
import { file } from '../core/contract.ts'
import { errCode, errorMessage, logger } from '../core/log.ts'
import { claudeBin, currentLink, installRoot } from '../core/paths.ts'
import { alivePid, readCmdline } from '../core/procfs.ts'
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
import { stagePackages, swapPackages } from './packages.ts'

const log = logger('dominus')
const say = (s: string): void => void process.stdout.write(`${s}\n`)
const fail = (s: string): number => {
  process.stderr.write(`dominus: ${s}\n`)
  return 1
}

const STOP_MS = 5000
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
  version           print the version in use and dominusd’s build`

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
export async function stopFrom(pidFile: string, isIt: (cmdline: string) => boolean, name: string, waitMs = STOP_MS): Promise<StopResult> {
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
  const end = Date.now() + waitMs
  while (Date.now() < end) {
    if (!alivePid(pid)) {
      log.info('process stopped', { id: name, pid })
      return 'stopped'
    }
    await sleep(100)
  }
  process.kill(pid, 'SIGKILL')
  log.warn('process killed', { id: name, pid, ms: waitMs })
  return 'killed'
}

const isDominusd = (cmdline: string): boolean => cmdline.includes('daemon/dominusd.ts')
const isApp = (cmdline: string): boolean => /electron/.test(cmdline)

function rebuildApp(dir: string): boolean {
  const desktop = join(dir, 'desktop')
  if (!existsSync(join(desktop, 'node_modules'))) {
    say(`  skipped the rebuild: ${desktop}/node_modules is missing (run ./install.sh --desktop)`)
    return false
  }
  say('  rebuilding the desktop app from the checkout')
  const t0 = Date.now()
  const r = spawnSync(process.execPath, ['build.mjs'], { cwd: desktop, stdio: 'inherit' })
  log.info('desktop rebuilt', { ok: r.status === 0, exit: r.status, ms: Date.now() - t0 })
  return r.status === 0
}

export function startApp(dir = currentDir(root)): string {
  if (!dir) return 'nothing is installed: run the installer first'
  const { cmd, args } = appCommand(dir)
  if (!existsSync(cmd)) return `the desktop app isn’t installed (${cmd} is missing)`
  const env = {
    ...process.env,
    DOMINUS_REPO: currentLink(root),
    ...(isCheckout(dir) ? { DOMINUS_DEV: '1' } : {}),
  }
  const child = spawn(cmd, args, { detached: true, stdio: 'ignore', env })
  child.on('error', err => log.error('app not started', { cmd: [cmd, ...args], err: errorMessage(err) }))
  child.unref()
  log.info('app started', { cmd: [cmd, ...args] })
  return ''
}

export async function restart({ daemonOnly = false } = {}): Promise<number> {
  const dir = currentDir(root)
  const staged = !daemonOnly && dir && isCheckout(dir) ? stagePackages(dir, say) : []
  const daemon = await stopFrom(file('dominusdPid'), isDominusd, 'dominusd')
  say(`  dominusd: ${daemon === StopResult.None ? 'not running' : daemon}`)
  if (daemonOnly) return 0
  const app = await stopFrom(file('desktopPid'), isApp, 'desktop')
  if (app !== StopResult.None) say(`  desktop app: ${app}`)
  if (dir && isCheckout(dir)) {
    swapPackages(staged, say)
    rebuildApp(dir)
  }
  const why = startApp(dir)
  say(`  desktop app: ${why || 'started'}`)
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

async function switchTo(name: string): Promise<number> {
  pointCurrent(name)
  refreshPlugins()
  const code = await restart()
  prune()
  return code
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
      return update()
    case 'restart':
      return restart({ daemonOnly: rest.includes('--daemon') })
    case 'rollback':
      return rollback()
    case 'use':
      return use(rest[0])
    case 'install':
      if (!rest[0]) return fail('install which file? dominus install <dominus-x.y.z-linux-x64.tar.gz>')
      return installTarball(rest[0])
    case 'version':
      return version()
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
