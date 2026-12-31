import { spawn } from 'node:child_process'
import type { Logger } from '../core/log.ts'
import { JOBS_DIR, JOBS_SOCKET, claudeBin } from '../core/paths.ts'
import { type Runner, run as runProc } from '../core/proc.ts'
import { type Tmux, tmuxOf } from '../core/tmux.ts'
import { type Host, createHost } from './coders/host.ts'
import { type Start, starter } from './start.ts'

const RUN_MS = 30_000
const HIDDEN_SOCKET = 'dominus-carry-on'
const run: Runner = (args, opts) => runProc(args, { timeout: RUN_MS, ...opts })

export type AgentClients = { run: Runner; tabs: Tmux; hidden: Tmux; hosted: Tmux; host: Host; claude: () => string; start: Start }

export function agentClients(log: Logger): AgentClients {
  const tmux = (socket?: string): Tmux => tmuxOf({ log, run, ...(socket ? { socket } : {}) }).tabs
  const hosted = tmux(JOBS_SOCKET)
  const host = createHost({ dir: JOBS_DIR, tmux: hosted, log })
  return {
    run,
    tabs: tmux(),
    hidden: tmux(HIDDEN_SOCKET),
    hosted,
    host,
    claude: () => claudeBin(),
    start: (plan, cwd, what) => starter({ spawn, claude: claudeBin(), host, log })(plan, cwd, what),
  }
}
