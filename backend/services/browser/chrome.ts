import { spawn } from 'node:child_process'
import { mkdirSync, utimesSync } from 'node:fs'
import type { Readable, Writable } from 'node:stream'
import type { Logger } from '../../core/log.ts'
import { isRunnable } from '../../core/paths.ts'

export const SCALE = 2
const PLACES = ['/usr/bin/google-chrome', '/usr/bin/google-chrome-stable', '/opt/google/chrome/chrome', '/usr/bin/chromium', '/usr/bin/chromium-browser', '/snap/bin/chromium']

export function chromePath(env: NodeJS.ProcessEnv = process.env, runnable: (path: string) => boolean = isRunnable): string | null {
  if (env.DOMINUS_CHROME) return env.DOMINUS_CHROME
  return PLACES.find(runnable) ?? null
}

export const chromeArgs = (profile: string): string[] => [
  '--headless=new',
  '--remote-debugging-pipe',
  `--user-data-dir=${profile}`,
  `--force-device-scale-factor=${SCALE}`,
  '--window-size=1280,800',
  '--password-store=basic',
  '--use-mock-keychain',
  '--no-first-run',
  '--no-default-browser-check',
  '--mute-audio',
  'about:blank',
]

export type Chrome = { send: (message: string) => void; listen: (onMessage: (message: string) => void, onExit: () => void) => void; close: () => void }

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
  const child = spawn(path, chromeArgs(profile), { stdio: ['ignore', 'ignore', 'ignore', 'pipe', 'pipe'] })
  const to = child.stdio[3] as Writable
  const from = child.stdio[4] as Readable
  let isGone = false
  let onExit: () => void = () => {}
  const gone = () => {
    if (isGone) return
    isGone = true
    log.info('browser stopped', { pid: child.pid, exit: child.exitCode })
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
      child.kill('SIGTERM')
    },
  }
}
