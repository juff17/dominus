import { join } from 'node:path'
import { AgentState, wasCut } from '../agents/classify.ts'
import { respawnOnce } from '../agents/respawn.ts'
import type { Job } from '../agents/stopped.ts'
import { transcriptReader } from '../agents/tail.ts'
import { errorMessage, logger } from '../core/log.ts'
import { isOnline } from '../core/online.ts'
import { CLAUDE_DIR, JOBS_DIR, JOBS_SOCKET, STATE, claudeBin } from '../core/paths.ts'
import { createHost } from '../agents/coders/host.ts'
import { type Runner, run as runProc } from '../core/proc.ts'
import { tmuxOf } from '../core/tmux.ts'
import { type CarryOn, carryOn } from '../services/carry-on.ts'
import { startAtLogin } from '../services/login-start.ts'
import { writeNote } from '../services/notes.ts'
import { nudge } from '../services/nudge.ts'
import { load as settings } from '../settings/settings.ts'
import type { Context } from './context.ts'

const STEP_MS = 1000
const RUN_MS = 60_000
const HIDDEN_SOCKET = 'dominus-carry-on'
const bounded: Runner = (args, opts) => runProc(args, { timeout: RUN_MS, ...opts })

export function openCarryOn(ctx: Pick<Context, 'state' | 'agent' | 'onAgentClosed'>, jobs: () => readonly Job[] | null): CarryOn {
  const log = logger('carry-on')
  const claude = claudeBin()
  const transcripts = transcriptReader(join(CLAUDE_DIR, 'projects'))
  const { tabs } = tmuxOf({ log, run: bounded })
  const { tabs: hidden } = tmuxOf({ log, run: bounded, socket: HIDDEN_SOCKET })
  const { tabs: hostTmux } = tmuxOf({ log, run: bounded, socket: JOBS_SOCKET })
  const host = createHost({ dir: JOBS_DIR, tmux: hostTmux, log })
  const isOn = () => settings()['hub.restartStopped']
  const isMoving = (id: string): boolean => {
    const a = ctx.agent(id)
    return a !== undefined && !a.stopped && (a.state === AgentState.Working || !a.cut)
  }
  const c = carryOn({
    agents: () => ctx.state()?.agents ?? null,
    jobs,
    isOn,
    isOnline: () => isOnline(),
    wasCut: s => wasCut(transcripts.read(s), Number.POSITIVE_INFINITY),
    nudge: (a, prompt) => nudge({ tabs, hidden, host, claude, isMoving }, a, prompt),
    restart: jobId => respawnOnce(jobId, () => (host.has(jobId) ? host.restart(jobId) : bounded([claude, 'respawn', jobId]))),
    note: (title, message, session) => void writeNote(title, message, { session, pane: '', pid: process.pid }),
    file: join(STATE, 'in-work.json'),
    now: Date.now,
    log,
  })
  ctx.onAgentClosed(a => c.closed(a.id))
  let wasOn: boolean | null = null
  setInterval(() => {
    const on = isOn()
    if (on !== wasOn) {
      wasOn = on
      startAtLogin(on, log)
    }
    c.step().catch(err => log.error('agents not carried on', { err: errorMessage(err) }))
  }, STEP_MS).unref()
  return c
}
