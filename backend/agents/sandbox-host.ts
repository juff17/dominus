import { spawnSync } from 'node:child_process'
import { accessSync, constants, readFileSync } from 'node:fs'
import { delimiter, join } from 'node:path'

import { t } from '../core/text.ts'

export const BWRAP = '/usr/local/libexec/dominus/bwrap'
export const BWRAP_PROFILE = '/etc/apparmor.d/dominus-bwrap'
export const BWRAP_SETTINGS = '/etc/claude-code/managed-settings.d/dominus.json'
const APPARMOR = '/sys/module/apparmor/parameters/enabled'

// What Claude Code's seccomp helper does inside bwrap when Unix sockets are blocked: make a user
// namespace of its own and map itself in.
export const nestedUserns = (unshare: string): string[] => ['--ro-bind', '/', '/', '--dev', '/dev', '--proc', '/proc', '--', unshare, '--user', '--map-root-user', 'true']

export type HostFiles = { read: (path: string) => string; executable: (path: string) => boolean; path: string; runs: (cmd: string, args: string[]) => boolean }

const read = (file: string): string => {
  try {
    return readFileSync(file, 'utf8')
  } catch {
    return ''
  }
}

const executable = (file: string): boolean => {
  try {
    accessSync(file, constants.X_OK)
    return true
  } catch {
    return false
  }
}

// A burst of sandboxed starts tries bwrap once, and the installer's changes still count within
// half a minute, with no dominusd restart.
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

export const realHost = (): HostFiles => ({ read, executable, path: process.env.PATH ?? '', runs })

const which = (f: HostFiles, cmd: string): string | undefined =>
  f.path
    .split(delimiter)
    .filter(Boolean)
    .map(dir => join(dir, cmd))
    .find(p => f.executable(p))

const onPath = (f: HostFiles, cmd: string): boolean => which(f, cmd) !== undefined

function bwrapPathOf(text: string): unknown {
  try {
    return JSON.parse(text)?.sandbox?.bwrapPath
  } catch {
    return undefined
  }
}

// Tried, not read from apparmor_restrict_unprivileged_userns: Ubuntu's bwrap-userns-restrict
// profile refuses the nested namespace to the system bwrap even when that sysctl is 0. With
// nothing to try it with yet, any AppArmor counts as blocked, since the copy is harmless where
// it isn't needed and the sandbox fails where it is.
export const nestedUsernsBlocked = (f: HostFiles): boolean => {
  const bwrap = which(f, 'bwrap')
  const unshare = which(f, 'unshare')
  if (bwrap && unshare) return !f.runs(bwrap, nestedUserns(unshare))
  return f.read(APPARMOR).trim() === 'Y'
}

// The copy is tried too, so a profile on disk that AppArmor didn't load doesn't count.
const copyWorks = (f: HostFiles): boolean => {
  const unshare = which(f, 'unshare')
  return unshare ? f.runs(BWRAP, nestedUserns(unshare)) : f.read(BWRAP_PROFILE).includes(`"${BWRAP}"`)
}

export const bwrapAllowed = (f: HostFiles): boolean =>
  !nestedUsernsBlocked(f) || (f.executable(BWRAP) && bwrapPathOf(f.read(BWRAP_SETTINGS)) === BWRAP && copyWorks(f))

export function sandboxHostRefusal(localSockets: boolean, f: HostFiles = realHost()): string | null {
  const missing = [['bwrap', 'bubblewrap'], ['socat', 'socat']].filter(([cmd]) => !onPath(f, cmd)).map(([, pkg]) => pkg)
  if (missing.length) return t('agents.sandbox.packagesMissing', { packages: missing.join(' and ') })
  if (!localSockets && !bwrapAllowed(f)) return t('agents.sandbox.apparmorMissing')
  return null
}
