// The tab server, where Claude's tabs run, by its socket. Calls never
// throw. A failure is logged at warn, at most once a minute per command since
// some are polled; `probe` calls fail as a matter of course, so theirs go to
// debug.

import type { Logger } from './log.ts'
import { TABS_SOCKET } from './paths.ts'
import { type RunResult, type Runner, type SyncOptions, type SyncRunner, run as runProc, runSync } from './proc.ts'

const REPEAT_MS = 60_000

// One tmux command's arguments, after `tmux` and the socket.
export type Tmux = (...args: string[]) => Promise<RunResult>
export type HubTmux = { tabs: Tmux; probeTabs: Tmux }
export type TmuxOptions = {
  log: Pick<Logger, 'enabled' | 'warn' | 'debug'>
  run?: Runner
  socket?: string
  now?: () => number
}

// A server that isn't running: no Ghostty window yet, or dominusd serving
// the desktop app alone. Nothing failed, so it's only debug.
const NO_SERVER = /no server running|error connecting to .*No such file or directory/
export const noServer = (err: string | undefined): boolean => NO_SERVER.test(err ?? '')

export function tmuxOf({ log, run = runProc, socket = TABS_SOCKET, now = Date.now }: TmuxOptions): HubTmux {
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
    tabs: (...args) => call(tabs(args)),
    probeTabs: (...args) => call(tabs(args), 'debug'),
  }
}

// The same servers for a caller that can't wait: a CLI, a key's write, a
// backdrop drawn within a frame. Nothing is logged here, as each such caller
// says what a failure means to it (no layout running yet is no news to
// Settings). `at` is a server by its socket's path, as $TMUX gives it.
export type TmuxSync = (...args: string[]) => RunResult
export type HubTmuxSync = { tabs: TmuxSync; at: (socketPath: string) => TmuxSync }
export type TmuxSyncOptions = { run?: SyncRunner; socket?: string; opts?: SyncOptions }

export function tmuxSyncOf({ run = runSync, socket = TABS_SOCKET, opts }: TmuxSyncOptions = {}): HubTmuxSync {
  return {
    tabs: (...args) => run(['tmux', '-L', socket, ...args], opts),
    at:
      socketPath =>
      (...args) =>
        run(['tmux', '-S', socketPath, ...args], opts),
  }
}
