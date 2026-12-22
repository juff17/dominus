import { spawnSync } from 'node:child_process'
import { existsSync, readFileSync, readdirSync, statSync } from 'node:fs'
import { homedir } from 'node:os'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'

import { BWRAP, bwrapAllowed, nestedUsernsBlocked, realHost } from '../../backend/agents/sandbox-host.ts'
import { logger, warnOnce } from '../../backend/core/log.ts'
import { type AptInfo, Kind, type Probe, REPO_PLUGINS, TOOLKITS, parseAptShow } from './plan.ts'

const log = logger('install')

export const [PLUGIN, DIAGRAMS] = REPO_PLUGINS
const REPO = join(dirname(fileURLToPath(import.meta.url)), '..', '..')
const DIAGRAM_DIR = join(REPO, 'plugins', 'diagram-pane')
const DESKTOP_DIR = join(REPO, 'desktop')
export const ELECTRON = join(DESKTOP_DIR, 'node_modules', 'electron', 'dist', 'electron')
export const RELEASE_ELECTRON = join(DESKTOP_DIR, 'electron', 'electron')
export const dominusBin = (): string => join(homedir(), '.local', 'bin', 'dominus')
export const launcherFile = (): string => join(homedir(), '.local', 'share', 'applications', 'dominus.desktop')
export const electronGlob = (kind: Kind): string => (kind === Kind.Dev ? ELECTRON : join(homedir(), '.local', 'share', 'dominus', 'versions', '*', 'desktop', 'electron', 'electron'))
const profileOf = (kind: Kind): string => (kind === Kind.Dev ? '/etc/apparmor.d/dominus-dev' : '/etc/apparmor.d/dominus')

const run = (cmd: string, args: string[]): { ok: boolean; out: string; exit: number | null; err: string } => {
  const r = spawnSync(cmd, args, { encoding: 'utf8', timeout: 30_000, stdio: ['ignore', 'pipe', 'pipe'] })
  return { ok: r.status === 0, out: r.stdout ?? '', exit: r.status, err: r.error?.message ?? r.stderr?.trim().slice(0, 300) ?? '' }
}

export const onPath = (cmd: string): boolean => run('sh', ['-c', 'command -v "$1"', 'sh', cmd]).ok

export const loggedIn = (cli: 'gh' | 'glab', host: string): boolean =>
  spawnSync(cli, ['auth', 'status', '--hostname', host], { timeout: 20_000, stdio: 'ignore' }).status === 0

export function claudeCommand(): string | null {
  if (onPath('claude')) return 'claude'
  const local = join(homedir(), '.local', 'bin', 'claude')
  return existsSync(local) ? local : null
}

function agyCommand(): string | null {
  if (onPath('agy')) return 'agy'
  const local = join(homedir(), '.local', 'bin', 'agy')
  return existsSync(local) ? local : null
}

export function installed(pkgs: string[]): Set<string> {
  const r = run('dpkg-query', ['-W', '-f', '${Package} ${db:Status-Status}\\n', ...pkgs])
  return new Set(r.out.split('\n').flatMap(l => (/^(\S+) installed$/.exec(l.trim()) ? [l.split(' ')[0]] : [])))
}

export function aptInfo(pkg: string): AptInfo | undefined {
  const r = run('apt-cache', ['show', '--no-all-versions', pkg])
  return r.ok ? (parseAptShow(r.out) ?? undefined) : undefined
}

export function userPlugins(claude: string | null): Set<string> {
  if (!claude) return new Set()
  const r = run(claude, ['plugin', 'list', '--json'])
  try {
    const list: unknown = JSON.parse(r.out)
    if (!Array.isArray(list)) return new Set()
    return new Set(list.filter(p => (p?.scope ?? 'user') === 'user').map(p => String(p?.id)))
  } catch (err) {
    log.warn('plugin list unreadable, so every plugin counts as missing', { cmd: [claude, 'plugin', 'list', '--json'], exit: r.exit, err: r.err || err })
    return new Set()
  }
}

export function packagesCurrent(dir: string): boolean {
  try {
    return statSync(join(dir, 'node_modules', '.package-lock.json')).mtimeMs >= statSync(join(dir, 'package-lock.json')).mtimeMs
  } catch (err) {
    warnOnce(log, 'installed packages unreadable', err, { path: dir })
    return false
  }
}

const read = (file: string): string => {
  try {
    return readFileSync(file, 'utf8')
  } catch (err) {
    warnOnce(log, 'file unreadable', err, { path: file })
    return ''
  }
}

export const electronReady = (kind: Kind): boolean => (kind === Kind.Dev ? packagesCurrent(DESKTOP_DIR) && existsSync(ELECTRON) : existsSync(RELEASE_ELECTRON))

export const desktopReady = (kind: Kind): boolean => electronReady(kind) && read(launcherFile()).includes(`"${dominusBin()}"`)

export const needsProfile = (kind: Kind): boolean =>
  read('/proc/sys/kernel/apparmor_restrict_unprivileged_userns').trim() === '1' && !read(profileOf(kind)).includes(`"${electronGlob(kind)}"`)

const bytesOf = (file: string): Buffer | null => {
  try {
    return readFileSync(file)
  } catch (err) {
    warnOnce(log, 'file unreadable', err, { path: file })
    return null
  }
}

export function needsBwrapProfile(): boolean {
  const host = realHost()
  if (!nestedUsernsBlocked(host)) return false
  const system = run('sh', ['-c', 'command -v bwrap']).out.trim()
  const ours = bytesOf(BWRAP)
  const theirs = system ? bytesOf(system) : null
  return !bwrapAllowed(host) || !ours || !theirs || !ours.equals(theirs)
}

export function aptListsEmpty(dir = '/var/lib/apt/lists'): boolean {
  try {
    return !readdirSync(dir).some(f => /_Packages(\.|$)/.test(f))
  } catch (err) {
    warnOnce(log, 'apt lists unreadable', err, { path: dir })
    return false
  }
}

const BINARY: Record<string, string> = { bubblewrap: 'bwrap', 'libsecret-tools': 'secret-tool' }

export function probe(pkgs: string[], kind: Kind = Kind.Dev): Probe {
  const apt = onPath('apt-get')
  const listed = apt ? installed(pkgs) : new Set<string>()
  const info = Object.fromEntries(pkgs.filter(p => apt && !listed.has(p)).map(p => [p, aptInfo(p)]))
  const have = new Set([...listed, ...pkgs.filter(p => !listed.has(p) && !info[p] && onPath(BINARY[p] ?? p))])
  const claude = claudeCommand()
  const agy = agyCommand()
  const plugins = userPlugins(claude)
  return {
    apt,
    aptEmpty: apt && aptListsEmpty(),
    installed: have,
    aptInfo: Object.fromEntries(Object.entries(info).filter(([p]) => !have.has(p))),
    claude: claude !== null,
    agy: agy !== null,
    plugin: plugins.has(PLUGIN),
    repoPlugins: REPO_PLUGINS.filter(id => plugins.has(id)),
    diagrams: plugins.has(DIAGRAMS) && (kind === Kind.Release || packagesCurrent(DIAGRAM_DIR)),
    toolkits: TOOLKITS.filter(k => plugins.has(k.id)).map(k => k.id),
    desktop: desktopReady(kind),
    electron: electronReady(kind),
    apparmor: needsProfile(kind),
    bwrapProfile: needsBwrapProfile(),
  }
}
