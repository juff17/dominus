import { accessSync, constants, readFileSync } from 'node:fs'
import { delimiter, join } from 'node:path'

import { t } from '../core/text.ts'

export const BWRAP = '/usr/local/libexec/dominus/bwrap'
export const BWRAP_PROFILE = '/etc/apparmor.d/dominus-bwrap'
export const BWRAP_SETTINGS = '/etc/claude-code/managed-settings.d/dominus.json'
const RESTRICT = '/proc/sys/kernel/apparmor_restrict_unprivileged_userns'

export type HostFiles = { read: (path: string) => string; executable: (path: string) => boolean; path: string }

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

export const realHost = (): HostFiles => ({ read, executable, path: process.env.PATH ?? '' })

const onPath = (f: HostFiles, cmd: string): boolean => f.path.split(delimiter).some(dir => dir && f.executable(join(dir, cmd)))

function bwrapPathOf(text: string): unknown {
  try {
    return JSON.parse(text)?.sandbox?.bwrapPath
  } catch {
    return undefined
  }
}

export const usernsRestricted = (f: HostFiles): boolean => f.read(RESTRICT).trim() === '1'

export const bwrapAllowed = (f: HostFiles): boolean =>
  !usernsRestricted(f) ||
  (f.executable(BWRAP) && f.read(BWRAP_PROFILE).includes(`"${BWRAP}"`) && bwrapPathOf(f.read(BWRAP_SETTINGS)) === BWRAP)

export function sandboxHostRefusal(localSockets: boolean, f: HostFiles = realHost()): string | null {
  const missing = [['bwrap', 'bubblewrap'], ['socat', 'socat']].filter(([cmd]) => !onPath(f, cmd)).map(([, pkg]) => pkg)
  if (missing.length) return t('agents.sandbox.packagesMissing', { packages: missing.join(' and ') })
  if (!localSockets && !bwrapAllowed(f)) return t('agents.sandbox.apparmorMissing')
  return null
}
