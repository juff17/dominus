import { type Host, createHost } from '../agents/coders/host.ts'
import type { Logger } from '../core/log.ts'
import { JOBS_DIR, JOBS_SOCKET, claudeBin } from '../core/paths.ts'
import { type Runner, run as runProc } from '../core/proc.ts'
import { type Tmux, tmuxOf } from '../core/tmux.ts'
import type { Clients } from '../services/nudge.ts'

const RUN_MS = 60_000
const HIDDEN_SOCKET = 'dominus-carry-on'
export const bounded: Runner = (args, opts) => runProc(args, { timeout: RUN_MS, ...opts })

export function openClients(log: Logger): Clients & { host: Host; hosted: Tmux } {
  const { tabs } = tmuxOf({ log, run: bounded })
  const { tabs: hidden } = tmuxOf({ log, run: bounded, socket: HIDDEN_SOCKET })
  const { tabs: hosted } = tmuxOf({ log, run: bounded, socket: JOBS_SOCKET })
  return { tabs, hidden, host: createHost({ dir: JOBS_DIR, tmux: hosted, log }), hosted, claude: claudeBin() }
}
