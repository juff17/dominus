// Config files are found from this module rather than from each caller's
// folder, so moving a module never breaks a path. The environment is read once,
// as the module loads.

import { accessSync, constants, readFileSync } from 'node:fs'
import { homedir } from 'node:os'
import { delimiter, dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { dir, file, socket } from './contract.ts'
import { errCode, errorMessage, logger } from './log.ts'

const env = process.env

// Approvals, notes and the stop marks: what lasts one login.
export const RUN = dir('run')
// What outlasts a login: settings, logs, the todo list, the review marks and
// the tray's lists (seen, dismissed, notified).
export const STATE = dir('state')
export const REVIEWED = join(STATE, 'reviewed')
// The files marked Viewed in the desktop's Changes tab (services/viewed.ts).
export const VIEWED = join(STATE, 'viewed')
// Where a hub's New agent form leaves what you chose for the hub to start: a
// folder sandbox.json denies writes to, so no sandboxed agent can plant one.
export const FORMS = join(STATE, 'forms')
export const TRAY_LISTS = join(STATE, 'tray.json')
export const STOPPED = join(RUN, 'stopped')
export const LAYOUT_RUN = dir('layoutRun')
// Touched by tmux.conf when the active tab changes; the viewer modes watch it.
export const TAB_CHANGED = file('tabChanged')
// Read by window <win>'s hub on OPEN_AGENT_KEY. One per window, so two hubs
// asked at once each get their own.
export const hubOpen = (win: number | string): string => join(RUN, `hub-open-${win}`)
export const CLAUDE_DIR = env.CLAUDE_CONFIG_DIR || join(homedir(), '.claude')
// Where the tab session saved the claude to run (tmux.conf), which
// Ghostty's own PATH may lack.
export const CLAUDE_FILE = file('claude')
type ClaudeBinOptions = { env?: NodeJS.ProcessEnv; read?: (path: string) => string; runnable?: (path: string) => boolean }

export const isRunnable = (path: string): boolean => {
  try {
    accessSync(path, constants.X_OK)
    return true
  } catch {
    // Not there or not executable: the next place is tried.
    return false
  }
}

// cmd in each of PATH's folders, in order. An empty entry is skipped, not
// taken as the current folder.
export const inPath = (cmd: string, path = env.PATH): string[] =>
  (path ?? '')
    .split(delimiter)
    .filter(Boolean)
    .map(dir => join(dir, cmd))

function savedClaude(read: (path: string) => string): string {
  try {
    return read(CLAUDE_FILE).trim()
  } catch (err) {
    // No tab session has saved one yet, as on a fresh install.
    const log = logger('paths')
    if (errCode(err) === 'ENOENT') log.debug('no saved claude path', { path: CLAUDE_FILE })
    else log.warn('saved claude path unreadable', { path: CLAUDE_FILE, err: errorMessage(err) })
    return ''
  }
}

// The claude to run, which Ghostty's own PATH usually lacks: AGENT_HUB_CLAUDE
// when set, else the first that runs of PATH's, the one the tab session saved
// and the installers' places, else a bare `claude` for PATH to find or fail
// on. bin/ghostty-hub asks for it here (`node core/paths.ts claude`), so the
// shell and Node look in the same places; with no Node that fits, it asks
// claude_bin in bin/lib/core.sh, which looks in these places too.
export function claudeBin({ env: e = env, read = p => readFileSync(p, 'utf8'), runnable = isRunnable }: ClaudeBinOptions = {}): string {
  if (e.AGENT_HUB_CLAUDE) return e.AGENT_HUB_CLAUDE
  const home = e.HOME || homedir()
  const places = [...inPath('claude', e.PATH), savedClaude(read), join(home, '.local/bin/claude'), join(home, '.claude/local/claude'), '/usr/local/bin/claude']
  return places.find(p => p && runnable(p)) ?? 'claude'
}

// The tab server (tmux.conf) and the outer layout server (layout.conf).
export const TABS_SOCKET = socket('tabs')
export const LAYOUT_SOCKET = socket('layout')

// ~/.config/ghostty, or this repo's copy.
export const CONF = resolve(dirname(fileURLToPath(import.meta.url)), '..')

export const bin = (name: string): string => join(CONF, 'bin', name)

export const conf = (path: string): string => join(CONF, path)

// Keeps the rest as typed, a trailing slash too, which path completion reads.
export const expandHome = (p: string): string => (p === '~' ? homedir() : p.startsWith('~/') ? homedir() + p.slice(1) : p)
// Only the home folder itself or a path inside it: /home/jo2 next to
// /home/jo would become ~2, which expandHome can't read back.
export const tilde = (p: string): string => {
  const home = homedir()
  return p === home || p.startsWith(`${home}/`) ? `~${p.slice(home.length)}` : p
}

// For bin/ghostty-hub: node paths.ts claude
if (import.meta.main && process.argv[2] === 'claude') process.stdout.write(`${claudeBin()}\n`)
