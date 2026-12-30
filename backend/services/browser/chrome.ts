import { spawn } from 'node:child_process'
import { mkdirSync, utimesSync } from 'node:fs'
import { join } from 'node:path'
import type { Readable, Writable } from 'node:stream'
import { writeAtomic } from '../../core/json.ts'
import type { Logger } from '../../core/log.ts'

export const SCALE = 2
export const chromeArgs = (profile: string): string[] => [
  '--ozone-platform=headless',
  '--use-angle=gl-egl',
  '--remote-debugging-pipe',
  `--user-data-dir=${profile}`,
  `--force-device-scale-factor=${SCALE}`,
  '--window-size=1280,800',
  '--password-store=basic',
  '--use-mock-keychain',
  '--no-first-run',
  '--no-default-browser-check',
  '--mute-audio',
  '--deny-permission-prompts',
  '--disable-print-preview',
  '--disable-component-update',
  '--disable-background-networking',
  '--disable-sync',
  '--disable-features=OptimizationHints,OptimizationGuideModelDownloading',
  '--no-startup-window',
]

export const DESKTOP_TOOLS = ['xdg-open', 'xdg-email', 'xdg-settings', 'xdg-mime', 'xdg-desktop-menu', 'xdg-icon-resource', 'kdialog', 'zenity', 'xmessage']

export function awayFromDesktop(tools: string, { DISPLAY: _, ...env }: NodeJS.ProcessEnv = process.env): NodeJS.ProcessEnv {
  return { ...env, PATH: `${tools}:${env.PATH ?? '/usr/bin:/bin'}`, WAYLAND_DISPLAY: 'none', DBUS_SESSION_BUS_ADDRESS: 'disabled:' }
}

function deadTools(profile: string): string {
  const dir = join(profile, 'tools')
  for (const name of DESKTOP_TOOLS) writeAtomic(join(dir, name), '#!/bin/sh\nexit 1\n', 0o700)
  return dir
}

const KILL_MS = 5000
const KEPT_ERRORS = 4000

export type Chrome = { send: (message: string) => void; listen: (onMessage: (message: string) => void, onExit: () => void) => void; close: () => Promise<void> }

export function messageReader(onMessage: (message: string) => void): (chunk: Buffer) => void {
  let parts: Buffer[] = []
  return chunk => {
    let from = 0
    for (let at = chunk.indexOf(0); at >= 0; at = chunk.indexOf(0, from)) {
      parts.push(chunk.subarray(from, at))
      const message = Buffer.concat(parts).toString('utf8')
      parts = []
      from = at + 1
      onMessage(message)
    }
    if (from < chunk.length) parts.push(chunk.subarray(from))
  }
}

export function launchChrome(path: string, profile: string, log: Logger): Chrome {
  mkdirSync(profile, { recursive: true, mode: 0o700 })
  const now = new Date()
  utimesSync(profile, now, now)
  const child = spawn(path, chromeArgs(profile), { env: awayFromDesktop(deadTools(profile)), stdio: ['ignore', 'ignore', 'pipe', 'pipe', 'pipe'] })
  const to = child.stdio[3] as Writable
  const from = child.stdio[4] as Readable
  let isGone = false
  let isAsked = false
  let errors = ''
  let onExit: () => void = () => {}
  let ended: () => void = () => {}
  const end = new Promise<void>(resolve => {
    ended = resolve
  })
  child.stderr?.on('data', (chunk: Buffer) => {
    errors = `${errors}${chunk.toString('utf8')}`.slice(-KEPT_ERRORS)
  })
  const gone = () => {
    if (isGone) return
    isGone = true
    const fields = { pid: child.pid, exit: child.exitCode, signal: child.signalCode }
    if (isAsked) log.info('browser stopped', fields)
    else log.error('browser stopped by itself', { ...fields, err: errors.trim() })
    ended()
    onExit()
  }
  child.on('error', err => {
    log.error('browser not started', { cmd: [path], err })
    gone()
  })
  child.on('exit', gone)
  for (const pipe of [to, from]) pipe.on('error', err => log.debug('browser pipe failed', { pid: child.pid, err }))
  log.info('browser started', { pid: child.pid, path: profile })
  return {
    send: message => {
      if (!isGone) to.write(`${message}\0`)
    },
    listen: (onMessage, exit) => {
      onExit = exit
      from.on('data', messageReader(onMessage))
      if (isGone) exit()
    },
    close: () => {
      isAsked = true
      if (isGone) return end
      child.kill('SIGTERM')
      const hard = setTimeout(() => child.kill('SIGKILL'), KILL_MS)
      hard.unref()
      return end.then(() => clearTimeout(hard))
    },
  }
}
