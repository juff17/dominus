// Other apps' windows: find one by its title and bring it to the front, on
// whichever virtual desktop it's on. Wayland lets no app do that to another,
// so it's asked of the compositor, each its own way: KWin (KDE, Wayland or
// X11) through its windows runner on D-Bus, Sway and Hyprland through their
// IPC tools, GNOME through the Window Calls extension when it's installed,
// and any other X11 desktop through wmctrl. With none of those there is no
// backend, and opening works as it did: the app opens, unraised.
//
// openOrFocus is the one way the desktop app opens something outside
// itself: the window that already shows it comes to the front; otherwise
// it's opened, and the window it lands in is brought to the front once it
// shows up.

import { readFileSync } from 'node:fs'
import { homedir } from 'node:os'
import { basename, dirname, join } from 'node:path'
import type { Logger } from './log.ts'
import { type Runner, run as realRun } from './proc.ts'

export type Win = { id: string; title: string }
export type Backend = {
  name: string
  // Every window there is, with whatever `terms` a backend needs to search
  // by when it can't list them all.
  list: (terms: string[]) => Promise<Win[]>
  activate: (w: Win) => Promise<boolean>
}
type Env = Record<string, string | undefined>

const TIMEOUT = { timeout: 3000 }

// ------------------------------------------------------------ backends

// One GVariant string as gdbus prints it: single quotes, or double quotes
// when it holds a single quote, with backslash escapes.
const GSTR = String.raw`'(?:[^'\\]|\\.)*'|"(?:[^"\\]|\\.)*"`
const unquote = (s: string): string =>
  s.slice(1, -1).replace(/\\u([0-9a-fA-F]{4})|\\(.)/g, (_, hex: string | undefined, c: string | undefined) => (hex ? String.fromCharCode(Number.parseInt(hex, 16)) : (c ?? '')))

// KWin's windows runner answers Match with (id, title, icon, type,
// relevance, properties) for each window; "window" lists them all, but
// KRunner translates that word, so the terms are asked for too.
export function kwinMatches(out: string): Win[] {
  const re = new RegExp(String.raw`\(\s*(${GSTR})\s*,\s*(${GSTR})\s*,\s*(?:${GSTR})\s*,`, 'g')
  return [...out.matchAll(re)].map(m => ({ id: unquote(m[1]), title: unquote(m[2]) }))
}

function kwin(run: Runner): Backend {
  const call = (method: string, ...args: string[]) => run(['gdbus', 'call', '--session', '--dest', 'org.kde.KWin', '--object-path', '/WindowsRunner', '--method', `org.kde.krunner1.${method}`, ...args], TIMEOUT)
  return {
    name: 'kwin',
    async list(terms) {
      const seen = new Map<string, Win>()
      for (const q of ['window', ...terms]) {
        const r = await call('Match', q)
        if (r.ok) for (const w of kwinMatches(r.out)) seen.set(w.id, w)
      }
      return [...seen.values()]
    },
    activate: async w => (await call('Run', w.id, '')).ok,
  }
}

type SwayNode = { id?: number; name?: string | null; type?: string; nodes?: SwayNode[]; floating_nodes?: SwayNode[]; app_id?: string | null; window?: number | null }
export function swayWindows(tree: SwayNode): Win[] {
  const out: Win[] = []
  const walk = (n: SwayNode) => {
    if ((n.type === 'con' || n.type === 'floating_con') && n.name && (n.app_id || n.window)) out.push({ id: String(n.id), title: n.name })
    for (const c of [...(n.nodes ?? []), ...(n.floating_nodes ?? [])]) walk(c)
  }
  walk(tree)
  return out
}

function sway(run: Runner): Backend {
  return {
    name: 'sway',
    async list() {
      const r = await run(['swaymsg', '-t', 'get_tree', '-r'], TIMEOUT)
      return r.ok ? swayWindows(JSON.parse(r.out) as SwayNode) : []
    },
    activate: async w => (await run(['swaymsg', `[con_id=${w.id}]`, 'focus'], TIMEOUT)).ok,
  }
}

function hyprland(run: Runner): Backend {
  return {
    name: 'hyprland',
    async list() {
      const r = await run(['hyprctl', '-j', 'clients'], TIMEOUT)
      if (!r.ok) return []
      return (JSON.parse(r.out) as { address: string; title: string }[]).map(c => ({ id: c.address, title: c.title }))
    },
    activate: async w => (await run(['hyprctl', 'dispatch', 'focuswindow', `address:${w.id}`], TIMEOUT)).ok,
  }
}

// The Window Calls extension (extensions.gnome.org 4724): GNOME Shell lets
// nothing else see or raise its windows under Wayland.
function gnome(run: Runner): Backend {
  const call = (method: string, ...args: string[]) =>
    run(['gdbus', 'call', '--session', '--dest', 'org.gnome.Shell', '--object-path', '/org/gnome/Shell/Extensions/Windows', '--method', `org.gnome.Shell.Extensions.Windows.${method}`, ...args], TIMEOUT)
  return {
    name: 'gnome',
    async list() {
      const r = await call('List')
      const json = r.ok ? r.out.match(new RegExp(GSTR))?.[0] : undefined
      if (!json) return []
      return (JSON.parse(unquote(json)) as { id: number; title?: string }[]).map(w => ({ id: String(w.id), title: w.title ?? '' }))
    },
    activate: async w => (await call('Activate', w.id)).ok,
  }
}

// `wmctrl -l`: id, desktop, host, then the title.
export function wmctrlWindows(out: string): Win[] {
  return out.split('\n').flatMap(line => {
    const m = line.match(/^(0x[0-9a-f]+)\s+-?\d+\s+\S+\s?(.*)$/i)
    return m ? [{ id: m[1], title: m[2] }] : []
  })
}

function wmctrl(run: Runner): Backend {
  return {
    name: 'wmctrl',
    async list() {
      const r = await run(['wmctrl', '-l'], TIMEOUT)
      return r.ok ? wmctrlWindows(r.out) : []
    },
    // -a switches to the window's desktop first, as EWMH asks.
    activate: async w => (await run(['wmctrl', '-i', '-a', w.id], TIMEOUT)).ok,
  }
}

const has = (env: Env, key: string, word: string) => (env[key] ?? '').toUpperCase().split(':').includes(word)

// The compositor's backend, or null when there's none to ask. A backend is
// only used when its tool answers, so a missing one costs a failed call.
export async function backendOf(env: Env = process.env, run: Runner = realRun): Promise<Backend | null> {
  if (!env.DBUS_SESSION_BUS_ADDRESS && !env.XDG_RUNTIME_DIR && !env.DISPLAY && !env.WAYLAND_DISPLAY) return null
  const answers = async (args: string[]) => (await run(args, TIMEOUT)).ok
  if (env.SWAYSOCK && (await answers(['swaymsg', '-t', 'get_version']))) return sway(run)
  if (env.HYPRLAND_INSTANCE_SIGNATURE && (await answers(['hyprctl', 'version']))) return hyprland(run)
  if (has(env, 'XDG_CURRENT_DESKTOP', 'KDE')) {
    if (await answers(['gdbus', 'introspect', '--session', '--dest', 'org.kde.KWin', '--object-path', '/WindowsRunner'])) return kwin(run)
  }
  if (has(env, 'XDG_CURRENT_DESKTOP', 'GNOME') && env.XDG_SESSION_TYPE !== 'x11') {
    const b = gnome(run)
    if ((await run(['gdbus', 'call', '--session', '--dest', 'org.gnome.Shell', '--object-path', '/org/gnome/Shell/Extensions/Windows', '--method', 'org.gnome.Shell.Extensions.Windows.List'], TIMEOUT)).ok) return b
    return null
  }
  if (env.DISPLAY && (env.XDG_SESSION_TYPE === 'x11' || !env.WAYLAND_DISPLAY) && (await answers(['wmctrl', '-m']))) return wmctrl(run)
  return null
}

// ------------------------------------------------------------ what shows it

// What a window that shows the thing looks like. `is` says it's the very
// thing (the folder, the ticket); `owner` that it's the app that will show
// it (the browser), whose window whose title changes, or that's new, after
// the open is where it went.
export type Target = { is: (w: Win) => boolean; owner?: (w: Win) => boolean; terms: string[] }

const words = (title: string): string[] =>
  title
    .split(/ [-—–·|] /)
    .map(s => s.trim())
    .filter(Boolean)

// VS Code and its kin title a window "<file> - <folder> - Visual Studio
// Code", the folder being the one opened, last; "● " marks a file not
// saved. A folder is the window that has it open. A file is the one
// showing it from its own folder: another project's .env, or a folder of
// the same name somewhere else, is not it.
const EDITORS = ['Visual Studio Code', 'VSCodium', 'Code - OSS', 'Cursor']
export function editorTarget(path: string): Target {
  const name = basename(path)
  const parent = basename(dirname(path))
  const app = (w: Win) => EDITORS.find(e => w.title.endsWith(e))
  return {
    is: w => {
      const e = app(w)
      if (!e || !name) return false
      // The folder comes after the file, before a profile's name if any.
      const ws = words(w.title.slice(0, -e.length).replace(/^● /, ''))
      const roots = ws.length > 1 ? ws.slice(1) : ws
      return roots.includes(name) || (ws.length > 1 && ws[0] === name && roots.includes(parent))
    },
    owner: w => !!app(w),
    terms: [name],
  }
}

// A file manager titles its window with the folder's name, alone (Files,
// Nemo) or before its own (Dolphin's "api — Dolphin"); home is "Home" in
// some.
export function folderTarget(path: string, manager: string, home = homedir()): Target {
  const names = [basename(path), ...(path === home ? ['Home'] : [])].filter(Boolean)
  return {
    is: w => {
      const [first = '', ...rest] = words(w.title)
      if (!names.includes(first)) return false
      return manager ? rest.some(r => r.includes(manager)) || rest.length === 0 : rest.length === 0
    },
    owner: manager ? w => w.title.includes(manager) : undefined,
    terms: names,
  }
}

// What a page's tab title holds, for the pages Dominus links to: a Jira
// ticket's key, a GitLab MR's !n, a GitHub PR's or issue's number with its
// repo. Others have none, and always open.
export function pageHints(url: string): string[] {
  let u: URL
  try {
    u = new URL(url)
  } catch {
    return []
  }
  const p = u.pathname
  // Jira titles the page "[ENG-412] …": the brackets keep a PR titled for
  // the ticket from passing for it.
  const jira = p.match(/\/browse\/([A-Z][A-Z0-9_]+-\d+)/)?.[1] ?? u.searchParams.get('selectedIssue')
  if (jira) return [`[${jira}]`]
  const mr = p.match(/\/-\/merge_requests\/(\d+)/)?.[1]
  if (mr) return [`!${mr}`]
  const gh = u.hostname.endsWith('github.com') ? p.match(/^\/([^/]+\/[^/]+)\/(pull|issues)\/(\d+)/) : null
  if (gh) return [`#${gh[3]}`, gh[1]]
  return []
}

// A browser shows the page in a window titled "<page> — <browser>": a
// window counts as the page's only when it's the browser's, so a terminal
// tab named for a ticket isn't taken for it.
const BROWSERS = ['Firefox', 'Chrome', 'Chromium', 'Brave', 'Vivaldi', 'Edge', 'Zen Browser', 'LibreWolf', 'Floorp', 'Opera']
export function pageTarget(url: string, browser: string): Target {
  const hints = pageHints(url)
  const names = browser ? [browser] : BROWSERS
  const owner = (w: Win) => names.some(n => w.title.endsWith(n) || w.title.includes(` ${n}`))
  return { is: w => hints.length > 0 && owner(w) && hints.every(h => hasToken(w.title, h)), owner, terms: hints.slice(0, 1) }
}

// Each hint whole: ENG-41 isn't ENG-412's tab, nor #12 #123's, nor acme/gad
// acme/gad.js's.
const escaped = (s: string): string => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
const hasToken = (title: string, hint: string): boolean => new RegExp(`(?<![\\w-])${escaped(hint)}(?![\\w.-])`).test(title)

// ------------------------------------------------------------ the default apps

// The Name= of the app that opens `mime` by default ("Dolphin", "Zen
// Browser"), as its window titles carry it; '' when it can't be had.
export async function defaultAppName(mime: string, env: Env = process.env, run: Runner = realRun): Promise<string> {
  const r = await run(['xdg-mime', 'query', 'default', mime], TIMEOUT)
  const id = r.ok ? r.out.trim().split('\n')[0] : ''
  if (!id.endsWith('.desktop')) return ''
  const home = env.HOME ?? homedir()
  const dirs = [env.XDG_DATA_HOME || join(home, '.local/share'), ...(env.XDG_DATA_DIRS || '/usr/local/share:/usr/share').split(':'), '/var/lib/flatpak/exports/share', join(home, '.local/share/flatpak/exports/share')]
  for (const dir of dirs) {
    try {
      const text = readFileSync(join(dir, 'applications', id), 'utf8')
      const name = text.match(/^Name=(.+)$/m)?.[1]?.trim()
      if (name) return name
    } catch {
      // Not in this one: the next folder may have it.
    }
  }
  return ''
}

// ------------------------------------------------------------ open or focus

export type OpenDeps = { backend: Backend | null; log: Pick<Logger, 'info' | 'warn' | 'debug'>; sleep?: (ms: number) => Promise<void>; waitMs?: number }

// The window showing `target` comes to the front; with none, `open` runs
// ('' when it went, else why not) and the window it lands in is brought to
// the front once it shows: one that `is` the target, else, for an owner,
// one of its windows that's new or whose title changed. Gives open's answer.
export async function openOrFocus(target: Target, open: () => Promise<string>, d: OpenDeps): Promise<string> {
  const { backend, log } = d
  if (!backend) return open()
  const sleep = d.sleep ?? ((ms: number) => new Promise<void>(r => setTimeout(r, ms)))
  let before: Win[] = []
  try {
    before = await backend.list(target.terms)
    const shown = before.find(target.is)
    if (shown) {
      const ok = await backend.activate(shown)
      log.info('window focused', { backend: backend.name, title: shown.title, ok })
      if (ok) return ''
    }
  } catch (err) {
    log.warn('windows unreadable', { backend: backend.name, err })
  }
  const why = await open()
  if (why) return why
  const was = new Map(before.map(w => [w.id, w.title]))
  const end = Date.now() + (d.waitMs ?? 10_000)
  while (Date.now() < end) {
    await sleep(250)
    try {
      const now = await backend.list(target.terms)
      const hit = now.find(target.is) ?? (target.owner ? now.find(w => target.owner?.(w) && was.get(w.id) !== w.title) : undefined)
      if (hit) {
        const ok = await backend.activate(hit)
        log.info('window raised', { backend: backend.name, title: hit.title, ok })
        return ''
      }
    } catch (err) {
      log.warn('windows unreadable', { backend: backend.name, err })
      return ''
    }
  }
  log.debug('window not seen', { backend: backend.name, terms: target.terms })
  return ''
}
