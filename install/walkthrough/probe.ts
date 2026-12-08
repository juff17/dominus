// What this machine already has, for plan.ts: Debian packages, Claude
// Code and this repo's plugins, the desktop app, and whether KDE Plasma 6 is
// running. Only reads; every command that fails counts as "not there".

import { spawnSync } from 'node:child_process'
import { existsSync, readFileSync, readdirSync, statSync } from 'node:fs'
import { homedir } from 'node:os'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'

import { CHROME } from '../../plugins/diagram-pane/hooks/chrome.ts'
import { type AptInfo, type Probe, REPO_PLUGINS, TOOLKITS, parseAptShow } from './plan.ts'

export const [PLUGIN, DIAGRAMS] = REPO_PLUGINS
const REPO = join(dirname(fileURLToPath(import.meta.url)), '..', '..')
const DIAGRAM_DIR = join(REPO, 'plugins', 'diagram-pane')
const DESKTOP_DIR = join(REPO, 'desktop')
// What install.sh's install_desktop leaves: Electron's binary in this
// checkout, the installed copy with the script that starts its version in
// use, and the launcher in the app menu that runs that script.
export const ELECTRON = join(DESKTOP_DIR, 'node_modules', 'electron', 'dist', 'electron')
export const desktopRoot = (): string => join(homedir(), '.local', 'share', 'dominus-desktop')
export const runnerFile = (): string => join(desktopRoot(), 'dominus-desktop')
export const launcherFile = (): string => join(homedir(), '.local', 'share', 'applications', 'dominus.desktop')
// The AppArmor profile attaches to every installed version's Electron.
export const electronGlob = (): string => join(desktopRoot(), 'versions', '*', 'electron', 'electron')
const PROFILE = '/etc/apparmor.d/dominus'
// mermaid.ts renders with it; puppeteer's own Chrome isn't downloaded.
export { CHROME }

const run = (cmd: string, args: string[]): { ok: boolean; out: string } => {
  const r = spawnSync(cmd, args, { encoding: 'utf8', timeout: 30_000, stdio: ['ignore', 'pipe', 'ignore'] })
  return { ok: r.status === 0, out: r.stdout ?? '' }
}

export const onPath = (cmd: string): boolean => run('sh', ['-c', 'command -v "$1"', 'sh', cmd]).ok

// The claude Claude Code's installer puts in ~/.local/bin, which isn't always
// on PATH yet.
export function claudeCommand(): string | null {
  if (onPath('claude')) return 'claude'
  const local = join(homedir(), '.local', 'bin', 'claude')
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

// The plugins installed at user scope; an unreadable list counts as none.
export function userPlugins(claude: string | null): Set<string> {
  if (!claude) return new Set()
  const r = run(claude, ['plugin', 'list', '--json'])
  try {
    const list: unknown = JSON.parse(r.out)
    if (!Array.isArray(list)) return new Set()
    return new Set(list.filter(p => (p?.scope ?? 'user') === 'user').map(p => String(p?.id)))
  } catch {
    return new Set()
  }
}

// npm ci has run since package-lock.json last changed (npm writes its own copy
// into node_modules).
export function packagesCurrent(dir: string): boolean {
  try {
    return statSync(join(dir, 'node_modules', '.package-lock.json')).mtimeMs >= statSync(join(dir, 'package-lock.json')).mtimeMs
  } catch {
    return false
  }
}

// plasmashell --version prints "plasmashell 6.6.6".
export function plasma6(): boolean {
  const m = /plasmashell (\d+)\./.exec(run('plasmashell', ['--version']).out)
  return !!m && Number(m[1]) >= 6
}

const read = (file: string): string => {
  try {
    return readFileSync(file, 'utf8')
  } catch {
    return ''
  }
}

// Its packages current here, installed, and in the app menu. dist/ isn't
// asked about: every run builds it again and installs that.
export const desktopReady = (): boolean =>
  packagesCurrent(DESKTOP_DIR) &&
  existsSync(ELECTRON) &&
  existsSync(join(desktopRoot(), 'current', 'electron', 'electron')) &&
  read(launcherFile()).includes(`"${runnerFile()}"`)

// Ubuntu 23.10 and later let a program make user namespaces only under an
// AppArmor profile that allows it; install.sh writes one naming the installed
// versions' Electron.
export const needsProfile = (): boolean =>
  read('/proc/sys/kernel/apparmor_restrict_unprivileged_userns').trim() === '1' && !read(PROFILE).includes(`"${electronGlob()}"`)

// apt with no package lists yet (a fresh cloud or container image, before
// apt update) knows no package at all; an unreadable folder isn't taken for
// that.
export function aptListsEmpty(dir = '/var/lib/apt/lists'): boolean {
  try {
    return !readdirSync(dir).some(f => /_Packages(\.|$)/.test(f))
  } catch {
    return false
  }
}

// Packages whose program has another name, for a machine without apt.
const BINARY: Record<string, string> = { bubblewrap: 'bwrap' }

export function probe(pkgs: string[]): Probe {
  const apt = onPath('apt-get')
  const listed = apt ? installed(pkgs) : new Set<string>()
  const info = Object.fromEntries(pkgs.filter(p => apt && !listed.has(p)).map(p => [p, aptInfo(p)]))
  // Without apt, or for one apt has no package for (Ghostty on an Ubuntu
  // LTS), the program on PATH says: a snap, an AppImage or a build of your
  // own isn't one dpkg knows.
  const have = new Set([...listed, ...pkgs.filter(p => !listed.has(p) && !info[p] && onPath(BINARY[p] ?? p))])
  const claude = claudeCommand()
  const plugins = userPlugins(claude)
  return {
    apt,
    aptEmpty: apt && aptListsEmpty(),
    installed: have,
    aptInfo: Object.fromEntries(Object.entries(info).filter(([p]) => !have.has(p))),
    claude: claude !== null,
    plugin: plugins.has(PLUGIN),
    repoPlugins: REPO_PLUGINS.filter(id => plugins.has(id)),
    diagrams: plugins.has(DIAGRAMS) && packagesCurrent(DIAGRAM_DIR),
    chrome: existsSync(CHROME),
    toolkits: TOOLKITS.filter(k => plugins.has(k.id)).map(k => k.id),
    desktop: desktopReady(),
    apparmor: needsProfile(),
  }
}
