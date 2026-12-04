// The layout's tmux servers: the window's own (bare `tmux`, which TMUX points
// at), the tab server, and the layout server by its socket, so the rail
// reaches a test's GHOSTTY_LAYOUT_SOCKET as the bin scripts do. Calls never
// throw. A failure is logged at warn, at most once a minute per command since
// some are polled; `probe` calls fail as a matter of course, so theirs go to
// debug.

import type { Logger } from './log.ts'
import { LAYOUT_SOCKET, TABS_SOCKET } from './paths.ts'
import { type RunResult, type Runner, type SyncOptions, type SyncRunner, run as runProc, runSync } from './proc.ts'

const REPEAT_MS = 60_000

// One tmux command's arguments, after `tmux` and the socket.
export type Tmux = (...args: string[]) => Promise<RunResult>
export type HubTmux = { outer: Tmux; tabs: Tmux; layout: Tmux; probeOuter: Tmux; probeTabs: Tmux }
export type TmuxOptions = {
  log: Pick<Logger, 'enabled' | 'warn' | 'debug'>
  run?: Runner
  socket?: string
  layoutSocket?: string
  now?: () => number
}

// The client's cell size in pixels: tmux's arguments for it, and its answer
// read, null when it has none (no client yet, or a tmux without the formats).
export const CELL_ARGS = ['display', '-p', '#{client_cell_width} #{client_cell_height}']
export function parseCell(r: RunResult): { cw: number; ch: number } | null {
  const [cw, ch] = r.out.trim().split(' ').map(Number)
  return r.ok && cw && ch ? { cw, ch } : null
}

// The folder of the active pane in session's active window.
export const paneFolderArgs = (session: string): string[] => ['display', '-p', '-t', `${session}:`, '#{pane_current_path}']

// A server that isn't running: no layout yet, or dominusd serving the
// desktop app alone. Nothing failed, so it's only debug.
const NO_SERVER = /no server running|error connecting to .*No such file or directory/
export const noServer = (err: string | undefined): boolean => NO_SERVER.test(err ?? '')

export function tmuxOf({ log, run = runProc, socket = TABS_SOCKET, layoutSocket = LAYOUT_SOCKET, now = Date.now }: TmuxOptions): HubTmux {
  const logged = new Map<string, number>()
  const call = async (cmd: string[], wanted: 'warn' | 'debug' = 'warn'): Promise<RunResult> => {
    const r = await run(cmd)
    const level = noServer(r.err) ? 'debug' : wanted
    if (!r.ok && log.enabled(level)) {
      const key = cmd.join(' ')
      const t = now()
      if (t - (logged.get(key) ?? -REPEAT_MS) >= REPEAT_MS) {
        if (logged.size > 100) logged.clear()
        logged.set(key, t)
        log[level]('tmux failed', { cmd, err: r.err })
      }
    }
    return r
  }
  const tabs = (args: string[]) => ['tmux', '-L', socket, ...args]
  return {
    outer: (...args) => call(['tmux', ...args]),
    tabs: (...args) => call(tabs(args)),
    layout: (...args) => call(['tmux', '-L', layoutSocket, ...args]),
    probeOuter: (...args) => call(['tmux', ...args], 'debug'),
    probeTabs: (...args) => call(tabs(args), 'debug'),
  }
}

// The same servers for a caller that can't wait: a CLI, a key's write, a
// backdrop drawn within a frame. Nothing is logged here, as each such caller
// says what a failure means to it (no layout running yet is no news to
// Settings). `at` is a server by its socket's path, as $TMUX gives it.
export type TmuxSync = (...args: string[]) => RunResult
export type HubTmuxSync = { tabs: TmuxSync; layout: TmuxSync; at: (socketPath: string) => TmuxSync }
export type TmuxSyncOptions = { run?: SyncRunner; socket?: string; layoutSocket?: string; opts?: SyncOptions }

export function tmuxSyncOf({ run = runSync, socket = TABS_SOCKET, layoutSocket = LAYOUT_SOCKET, opts }: TmuxSyncOptions = {}): HubTmuxSync {
  return {
    tabs: (...args) => run(['tmux', '-L', socket, ...args], opts),
    layout: (...args) => run(['tmux', '-L', layoutSocket, ...args], opts),
    at:
      socketPath =>
      (...args) =>
        run(['tmux', '-S', socketPath, ...args], opts),
  }
}

// The pane marked @peek in `list-panes -F '#{pane_id} #{@peek}'` output.
export const markedPane = (list: string): string | undefined => list.split('\n').map(l => l.split(' ')).find(([, mark]) => mark === '1')?.[0]

// The active window in `list-windows -F '#{window_active} #{window_id}'` output.
export const activeWindow = (out: string): string | null => out.split('\n').find(l => l.startsWith('1 '))?.slice(2) ?? null
