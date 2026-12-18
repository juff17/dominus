import { Level, type Logger } from './log.ts'
import { TABS_SOCKET } from './paths.ts'
import { type RunResult, type Runner, type SyncOptions, type SyncRunner, run as runProc, runSync } from './proc.ts'

const REPEAT_MS = 60_000

export type Tmux = (...args: string[]) => Promise<RunResult>
export type HubTmux = { tabs: Tmux; probeTabs: Tmux }
export type TmuxOptions = {
  log: Pick<Logger, 'enabled' | 'warn' | 'debug'>
  run?: Runner
  socket?: string
  now?: () => number
}

const NO_SERVER = /no server running|error connecting to .*No such file or directory/
export const noServer = (err: string | undefined): boolean => NO_SERVER.test(err ?? '')

export function tmuxOf({ log, run = runProc, socket = TABS_SOCKET, now = Date.now }: TmuxOptions): HubTmux {
  const logged = new Map<string, number>()
  const call = async (cmd: string[], wanted: 'warn' | 'debug' = Level.Warn): Promise<RunResult> => {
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
    probeTabs: (...args) => call(tabs(args), Level.Debug),
  }
}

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
