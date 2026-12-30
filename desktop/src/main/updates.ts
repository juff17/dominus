import { spawn } from 'node:child_process'
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { errCode, errorMessage, logger } from '../../../backend/core/log.ts'
import { rec, records, str } from '../../../backend/core/json.ts'
import { CLAUDE_DIR } from '../../../backend/core/paths.ts'
import { isNewer, latestUrl, parseLatest } from '../../../backend/release/layout.ts'
import type { Notice } from './notices.ts'

const log = logger('desktop')

const CHECK_EVERY_MS = 24 * 60 * 60_000
const CHECK_TIMEOUT_MS = 10_000

export const isDev = (): boolean => process.env.DOMINUS_DEV === '1'

const dominusCli = (): string => join(process.env.DOMINUS_REPO ?? join(import.meta.dirname, '..', '..'), 'backend', 'bin', 'dominus')

export async function newerRelease(have: string, get: typeof fetch = fetch): Promise<string | null> {
  const res = await get(latestUrl(), { signal: AbortSignal.timeout(CHECK_TIMEOUT_MS), headers: { accept: 'application/json' } })
  if (!res.ok) throw new Error(`latest.json answered ${res.status}`)
  const latest = parseLatest(await res.json())
  if (!latest) throw new Error("latest.json isn't a release description")
  return isNewer(latest.version, have) ? latest.version : null
}

type ReleaseWatch = { check: () => Promise<void>; stop: () => void }

export function watchReleases(have: string, notify: (n: Notice) => void, get: typeof fetch = fetch): ReleaseWatch {
  if (isDev()) return { check: async () => {}, stop: () => {} }
  const check = async () => {
    const t0 = Date.now()
    try {
      const version = await newerRelease(have, get)
      log.info('update checked', { id: version ?? have, newer: version !== null, ms: Date.now() - t0 })
      if (version) notify({ kind: 'update', version })
    } catch (err) {
      log.warn('update check failed', { err: errorMessage(err), ms: Date.now() - t0 })
    }
  }
  const timer = setInterval(() => void check(), CHECK_EVERY_MS)
  timer.unref()
  return { check, stop: () => clearInterval(timer) }
}

export const SkewStep = { Same: 'same', Restart: 'restart', Notice: 'notice' } as const
export type SkewStep = (typeof SkewStep)[keyof typeof SkewStep]

export function skewStep(app: string, daemon: string, restarted: boolean): SkewStep {
  if (!app || !daemon || app === daemon) return SkewStep.Same
  return restarted ? SkewStep.Notice : SkewStep.Restart
}

export function oneAtATime(run: () => Promise<void>): () => Promise<void> {
  let isRunning = false
  let isAskedAgain = false
  const start = async (): Promise<void> => {
    if (isRunning) {
      isAskedAgain = true
      return
    }
    isRunning = true
    isAskedAgain = false
    try {
      await run()
    } finally {
      isRunning = false
    }
    if (isAskedAgain) await start()
  }
  return start
}

export function pluginVersion(text: string, id = 'dominus@dominus'): string {
  try {
    const list = records(rec(rec(JSON.parse(text)).plugins)[id])
    return str(list.find(p => (p.scope ?? 'user') === 'user')?.version)
  } catch (err) {
    log.warn('installed plugins unparsable', { err: errorMessage(err) })
    return ''
  }
}

export function installedPlugin(path = join(CLAUDE_DIR, 'plugins', 'installed_plugins.json')): string {
  try {
    return pluginVersion(readFileSync(path, 'utf8'))
  } catch (err) {
    if (errCode(err) !== 'ENOENT') log.warn('installed plugins unreadable', { path, err: errorMessage(err) })
    return ''
  }
}

export function runCli(args: string[], { wait = false, detached = !wait }: { wait?: boolean; detached?: boolean } = {}): Promise<number | null> {
  const cmd = dominusCli()
  return new Promise(resolve => {
    const child = spawn(cmd, args, { detached, stdio: 'ignore' })
    child.on('error', err => {
      log.error('dominus not run', { cmd: [cmd, ...args], err: errorMessage(err) })
      resolve(null)
    })
    if (!wait) {
      child.unref()
      log.info('dominus started', { cmd: [cmd, ...args] })
      return resolve(0)
    }
    child.on('close', code => {
      log.info('dominus ran', { cmd: [cmd, ...args], exit: code })
      resolve(code)
    })
  })
}
