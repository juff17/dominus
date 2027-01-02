import { join } from 'node:path'
import { AgentState, wasCut } from '../../agents/classify.ts'
import { respawnIn, respawnOnce } from '../../agents/respawn.ts'
import type { Job as BgJob } from '../../agents/stopped.ts'
import type { Module } from '../../server/module.ts'
import { byId } from '../../agents/owner.ts'
import { transcriptReader } from '../../agents/tail.ts'
import { logger } from '../../core/log.ts'
import { isOnline } from '../../core/online.ts'
import { CLAUDE_DIR, STATE } from '../../core/paths.ts'
import { type CarryOn, carryOn } from './carry-on.ts'
import { startAtLogin } from './login-start.ts'
import { nudge } from '../../agents/nudge.ts'
import { load as settings } from '../../settings/settings.ts'
import { agentClients } from '../../agents/clients.ts'
import type { Context } from '../../server/context.ts'
import type { Job } from '../../core/jobs.ts'
import { writeNote } from '../workspace/public.ts'

const STEP_MS = 1000
const RESPAWN_MS = 60_000

export function openCarryOn(ctx: Pick<Context, 'state' | 'agents'>, listed: () => readonly BgJob[] | null): Partial<Module> & { carryOn: CarryOn } {
  const log = logger('carry-on')
  const clients = agentClients(log)
  const transcripts = transcriptReader(join(CLAUDE_DIR, 'projects'))
  const isOn = () => settings()['hub.restartStopped']
  const isMoving = (id: string): boolean => {
    const a = byId(ctx.agents(), id)
    return a !== undefined && !a.stopped && (a.state === AgentState.Working || !a.cut)
  }
  const c = carryOn({
    agents: () => ctx.state()?.agents ?? null,
    jobs: listed,
    isOn,
    isOnline: () => isOnline(),
    wasCut: s => wasCut(transcripts.read(s), Number.POSITIVE_INFINITY, Number.POSITIVE_INFINITY),
    nudge: (a, prompt) => nudge({ ...clients, isMoving }, a, prompt),
    restart: (jobId, cwd) => respawnIn(cwd, jobId, () => respawnOnce(jobId, () => (clients.host.has(jobId) ? clients.host.restart(jobId) : clients.run([clients.claude(), 'respawn', jobId], { timeout: RESPAWN_MS })))),
    note: (title, message, session) => void writeNote(title, message, { session, pane: '', pid: process.pid }),
    file: join(STATE, 'in-work.json'),
    now: Date.now,
    log,
  })
  let wasOn: boolean | null = null
  const jobs: Job[] = [
    {
      name: 'follow sessions at work',
      everyMs: STEP_MS,
      run: () => {
        const on = isOn()
        if (on !== wasOn) {
          wasOn = on
          startAtLogin(on, log)
        }
        c.look()
      },
    },
    { name: 'carry on', everyMs: STEP_MS, run: c.act },
  ]
  return { carryOn: c, jobs, on: [{ 'agent closed': a => c.closed(a.id) }] }
}
