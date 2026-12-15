import { existsSync, readFileSync, readdirSync, readlinkSync, realpathSync } from 'node:fs'
import { homedir } from 'node:os'
import { basename, join } from 'node:path'
import { errCode } from '../core/log.ts'

type Env = Record<string, string | undefined>

export const DEV = 'dev'
export const LATEST_URL = 'https://github.com/juff17/dominus/releases/latest/download/latest.json'

const home = (env: Env): string => env.HOME || homedir()

export const installRoot = (env: Env = process.env): string => env.DOMINUS_HOME || join(home(env), '.local', 'share', 'dominus')
export const currentLink = (root: string): string => join(root, 'current')
export const versionsDir = (root: string): string => join(root, 'versions')
export const versionDir = (root: string, name: string): string => join(versionsDir(root), name)
export const binLink = (env: Env = process.env): string => join(home(env), '.local', 'bin', 'dominus')
export const changelogUrl = (version: string): string => `https://raw.githubusercontent.com/juff17/dominus/v${version}/CHANGELOG.md`
export const latestUrl = (env: Env = process.env): string => env.DOMINUS_LATEST_URL || LATEST_URL

export type Version = readonly [number, number, number]

export function parseVersion(text: string): Version | null {
  const m = /^v?(\d+)\.(\d+)\.(\d+)$/.exec(text.trim())
  return m ? [Number(m[1]), Number(m[2]), Number(m[3])] : null
}

export function compareVersions(a: string, b: string): number {
  const x = parseVersion(a)
  const y = parseVersion(b)
  if (!x || !y) return x ? 1 : y ? -1 : 0
  for (let i = 0; i < 3; i++) if (x[i] !== y[i]) return x[i] - y[i]
  return 0
}

export const isNewer = (candidate: string, than: string): boolean => parseVersion(candidate) !== null && compareVersions(candidate, than) > 0

export const isCheckout = (dir: string): boolean => existsSync(join(dir, '.git'))

export function readVersion(dir: string): string {
  try {
    return readFileSync(join(dir, 'VERSION'), 'utf8').trim()
  } catch (err) {
    if (errCode(err) === 'ENOENT') return ''
    throw err
  }
}

export function currentName(root: string): string | null {
  try {
    return basename(readlinkSync(currentLink(root)))
  } catch (err) {
    if (errCode(err) === 'ENOENT' || errCode(err) === 'EINVAL') return null
    throw err
  }
}

export function currentDir(root: string): string | null {
  try {
    return realpathSync(currentLink(root))
  } catch (err) {
    if (errCode(err) === 'ENOENT') return null
    throw err
  }
}

export function installedReleases(root: string): string[] {
  let names: string[]
  try {
    names = readdirSync(versionsDir(root))
  } catch (err) {
    if (errCode(err) === 'ENOENT') return []
    throw err
  }
  return names.filter(n => parseVersion(n) !== null).sort((a, b) => compareVersions(b, a))
}

export function resolveUse(want: string, releases: readonly string[]): string | null {
  if (want === DEV) return DEV
  if (want === 'release') return releases[0] ?? null
  const name = want.replace(/^v/, '')
  return releases.includes(name) ? name : null
}

export function previousRelease(releases: readonly string[], current: string): string | null {
  if (current === DEV) return releases[0] ?? null
  return releases.find(r => compareVersions(r, current) < 0) ?? null
}

export function kept(releases: readonly string[], current: string): Set<string> {
  const other = releases.find(r => r !== current)
  return new Set([current, ...(other ? [other] : [])])
}

export function toPrune(names: readonly string[], keep: ReadonlySet<string>): string[] {
  return names.filter(n => n !== DEV && !keep.has(n))
}

export type Latest = { version: string; url: string; sha256: string }

export function parseLatest(value: unknown): Latest | null {
  if (!value || typeof value !== 'object') return null
  const o = value as Record<string, unknown>
  const { version, url, sha256 } = o
  if (typeof version !== 'string' || !parseVersion(version)) return null
  if (typeof url !== 'string' || !/^https:\/\//.test(url)) return null
  if (typeof sha256 !== 'string' || !/^[0-9a-f]{64}$/.test(sha256)) return null
  return { version: version.replace(/^v/, ''), url, sha256 }
}

export type AppCommand = { cmd: string; args: string[] }

export function appCommand(dir: string): AppCommand {
  if (isCheckout(dir)) return { cmd: join(dir, 'desktop', 'node_modules', 'electron', 'dist', 'electron'), args: [join(dir, 'desktop')] }
  return { cmd: join(dir, 'desktop', 'electron', 'electron'), args: [join(dir, 'desktop', 'app')] }
}
