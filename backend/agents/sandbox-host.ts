import { spawnSync } from 'node:child_process'
import { readFileSync } from 'node:fs'
import { delimiter, join } from 'node:path'

import { logger, warnOnce } from '../core/log.ts'
import { isRunnable } from '../core/paths.ts'
import { t } from '../core/text.ts'

const log = logger('sandbox')

export const BWRAP = '/usr/local/libexec/dominus/bwrap'
export const BWRAP_PROFILE = '/etc/apparmor.d/dominus-bwrap'
export const BWRAP_SETTINGS = '/etc/claude-code/managed-settings.d/dominus.json'
const APPARMOR = '/sys/module/apparmor/parameters/enabled'

const nestedUserns = (unshare: string): string[] => ['--ro-bind', '/', '/', '--dev', '/dev', '--proc', '/proc', '--', unshare, '--user', '--map-root-user', 'true']

export type HostFiles = { read: (path: string) => string; executable: (path: string) => boolean; path: string; runs: (cmd: string, args: string[]) => boolean }

const read = (file: string): string => {
  try {
    return readFileSync(file, 'utf8')
  } catch (err) {
    warnOnce(log, 'sandbox file unreadable', err, { path: file })
    return ''
  }
}

const TRIED_MS = 30_000
const tried = new Map<string, { ok: boolean; at: number }>()
const runs = (cmd: string, args: string[]): boolean => {
  const key = [cmd, ...args].join('\0')
  const hit = tried.get(key)
  if (hit && Date.now() - hit.at < TRIED_MS) return hit.ok
  const ok = spawnSync(cmd, args, { stdio: 'ignore', timeout: 5000 }).status === 0
  tried.set(key, { ok, at: Date.now() })
  return ok
}

export const realHost = (): HostFiles => ({ read, executable: isRunnable, path: process.env.PATH ?? '', runs })

const which = (f: HostFiles, cmd: string): string | undefined =>
  f.path
    .split(delimiter)
    .filter(Boolean)
    .map(dir => join(dir, cmd))
    .find(p => f.executable(p))

const onPath = (f: HostFiles, cmd: string): boolean => which(f, cmd) !== undefined

function bwrapPathOf(text: string): unknown {
  if (!text) return undefined
  try {
    return JSON.parse(text)?.sandbox?.bwrapPath
  } catch (err) {
    warnOnce(log, 'sandbox settings not JSON', err, { path: BWRAP_SETTINGS })
    return undefined
  }
}

export const nestedUsernsBlocked = (f: HostFiles): boolean => {
  const bwrap = which(f, 'bwrap')
  const unshare = which(f, 'unshare')
  if (bwrap && unshare) return !f.runs(bwrap, nestedUserns(unshare))
  return f.read(APPARMOR).trim() === 'Y'
}

const copyWorks = (f: HostFiles): boolean => {
  const unshare = which(f, 'unshare')
  return unshare ? f.runs(BWRAP, nestedUserns(unshare)) : f.read(BWRAP_PROFILE).includes(`"${BWRAP}"`)
}

export const bwrapAllowed = (f: HostFiles): boolean =>
  !nestedUsernsBlocked(f) || (f.executable(BWRAP) && bwrapPathOf(f.read(BWRAP_SETTINGS)) === BWRAP && copyWorks(f))

export function sandboxHostRefusal(localSockets: boolean, f: HostFiles = realHost()): string | null {
  const missing = [['bwrap', 'bubblewrap'], ['socat', 'socat']].filter(([cmd]) => !onPath(f, cmd)).map(([, pkg]) => pkg)
  if (missing.length) return t('agents.sandbox.packagesMissing', { n: missing.length, packages: missing.join(' and ') })
  if (!localSockets && !bwrapAllowed(f)) return t('agents.sandbox.apparmorMissing')
  return null
}
