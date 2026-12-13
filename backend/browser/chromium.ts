import { type ChildProcess, spawn } from 'node:child_process'
import { readdirSync } from 'node:fs'
import { homedir } from 'node:os'
import { join } from 'node:path'
import type { Readable, Writable } from 'node:stream'
import { StringDecoder } from 'node:string_decoder'
import { logger } from '../core/log.ts'
import { inPath, isRunnable } from '../core/paths.ts'

const log = logger('browser')

const SYSTEM = ['google-chrome-stable', 'google-chrome', 'chromium', 'chromium-browser']
const STDERR_KEPT = 4000

export const WIDTH = 1280
export const HEIGHT = 800

const ARGS = [
  '--remote-debugging-pipe',
  '--headless=new',
  '--no-first-run',
  '--no-default-browser-check',
  '--disable-background-networking',
  '--disable-background-timer-throttling',
  '--disable-backgrounding-occluded-windows',
  '--disable-renderer-backgrounding',
  '--disable-breakpad',
  '--disable-component-update',
  '--disable-default-apps',
  '--disable-dev-shm-usage',
  '--disable-extensions',
  '--disable-hang-monitor',
  '--disable-popup-blocking',
  '--disable-prompt-on-repost',
  '--disable-sync',
  '--metrics-recording-only',
  '--password-store=basic',
  '--use-mock-keychain',
  `--window-size=${WIDTH},${HEIGHT}`,
]

export type Find = { path?: string; home?: string; runnable?: (p: string) => boolean; list?: (dir: string) => string[] }

const playwrightBuilds = (home: string, list: (dir: string) => string[]): string[] => {
  const root = join(home, '.cache', 'ms-playwright')
  const builds = list(root)
    .map(d => /^chromium-(\d+)$/.exec(d))
    .filter(m => m !== null)
    .sort((a, b) => Number(b[1]) - Number(a[1]))
  return builds.flatMap(m => ['chrome-linux64', 'chrome-linux'].map(d => join(root, m[0], d, 'chrome')))
}

const listDir = (dir: string): string[] => {
  try {
    return readdirSync(dir)
  } catch {
    return []
  }
}

export function findChromium({ path = process.env.PATH, home = homedir(), runnable = isRunnable, list = listDir }: Find = {}): string | null {
  const system = SYSTEM.flatMap(cmd => inPath(cmd, path)).filter(p => !p.startsWith('/snap/'))
  return [...system, ...playwrightBuilds(home, list)].find(p => runnable(p)) ?? null
}

export type Pipe = {
  pid: number
  send: (text: string) => void
  onMessage: (fn: (text: string) => void) => void
  onExit: (fn: (code: number | null, stderr: string) => void) => void
  kill: () => void
}

export function chromiumArgs(profile: string, isSandboxed: boolean): string[] {
  return [...ARGS, `--user-data-dir=${profile}`, ...(isSandboxed ? [] : ['--no-sandbox']), 'about:blank']
}

export function overPipe(child: ChildProcess): Pipe {
  const toBrowser = child.stdio[3] as Writable | null
  const fromBrowser = child.stdio[4] as Readable | null
  const text = new StringDecoder('utf8')
  const onMessage: ((text: string) => void)[] = []
  const onExit: ((code: number | null, stderr: string) => void)[] = []
  let stderr = ''
  let rest = ''
  child.stderr?.on('data', (b: Buffer) => {
    stderr = (stderr + b.toString()).slice(-STDERR_KEPT)
  })
  fromBrowser?.on('data', (b: Buffer) => {
    const parts = (rest + text.write(b)).split('\0')
    rest = parts.pop() ?? ''
    for (const p of parts) for (const fn of onMessage) fn(p)
  })
  for (const s of [toBrowser, fromBrowser]) s?.on('error', err => log.debug('pipe failed', { id: child.pid, err }))
  let exited = false
  const exit = (code: number | null) => {
    if (exited) return
    exited = true
    for (const fn of onExit) fn(code, stderr)
  }
  child.on('error', err => {
    stderr = `${stderr}${err.message}\n`.slice(-STDERR_KEPT)
    exit(null)
  })
  child.on('exit', exit)
  return {
    pid: child.pid ?? 0,
    send: message => {
      if (toBrowser?.writable) toBrowser.write(`${message}\0`)
    },
    onMessage: fn => void onMessage.push(fn),
    onExit: fn => void onExit.push(fn),
    kill: () => {
      if (child.exitCode === null && child.signalCode === null) child.kill('SIGKILL')
    },
  }
}

export function launchChromium(exe: string, profile: string, isSandboxed: boolean): Pipe {
  const child = spawn(exe, chromiumArgs(profile, isSandboxed), { stdio: ['ignore', 'ignore', 'pipe', 'pipe', 'pipe'] })
  return overPipe(child)
}

export const isSandboxFailure = (stderr: string): boolean => /no usable sandbox|setuid sandbox|zygote_host_impl|namespace/i.test(stderr)
