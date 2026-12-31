import { join } from 'node:path'
import { launch } from '../../agents/launch.ts'
import { type Agent, AgentState } from '../../agents/classify.ts'
import { findTranscript } from '../../agents/tail.ts'
import { errorMessage } from '../../core/log.ts'
import { CLAUDE_DIR, expandHome } from '../../core/paths.ts'
import { installedSkills } from '../../core/skills.ts'
import { closable } from '../../agents/control.ts'
import { nudge } from '../../agents/nudge.ts'
import { BgWhatKind } from '../../agents/start.ts'
import { closeFiledWriters } from './filed-cleanup.ts'
import { type DraftsService, draftsService } from './draft-service.ts'
import { type Draft, current, draftStore } from './drafts.ts'
import { ticketsDir } from './ticket-world.ts'
import { defaultFolder, load as settings } from '../../settings/settings.ts'
import { agentClients } from '../../agents/clients.ts'
import type { Context } from '../../server/context.ts'
import type { Result } from '../../core/result.ts'
import type { Module } from '../../server/module.ts'
import { writeNote } from '../workspace/public.ts'
import type { Tickets } from './open.ts'

const CLOSE_TICK_MS = 2000
const NOTES_TICK_MS = 2000
const STOP_MS = 20_000
const agentsOf = (ctx: Context) => (ctx.state() ? ctx.agents() : null)

export function openDrafts(ctx: Context, k: Tickets, close: (a: Agent) => Promise<Result>): Partial<Module> & { drafts: DraftsService } {
  const store = draftStore(join(ticketsDir(), 'drafts'))
  const clients = agentClients(ctx.log)
  const drafts = draftsService({
    store,
    now: Date.now,
    agents: () => agentsOf(ctx),
    start: (spec, again, title) => clients.start(launch(spec), spec.cwd, { id: spec.id, kind: BgWhatKind.Agent, title, again, fields: { model: spec.model, effort: spec.effort } }),
    stop: jobId => (clients.host.has(jobId) ? clients.host.stop(jobId) : clients.run([clients.claude(), 'stop', jobId], { timeout: STOP_MS })),
    tell: (a, prompt) => {
      const at = Date.now()
      const isMoving = (id: string): boolean => {
        const now = ctx.agent(id)
        return !!now && !now.stopped && (now.state === AgentState.Working || now.state === AgentState.Needs || now.since > at)
      }
      return nudge({ ...clients, isMoving }, a, prompt)
    },
    hasSession: (session, cwd) => findTranscript(join(CLAUDE_DIR, 'projects'), { sessionId: session, cwd }) !== null,
    writer: board => k.svc.writer(board),
    board: () => (k.m.board ? { id: k.m.board.id, name: k.m.board.name, sprint: k.m.board.sprint } : null),
    provider: 'jira',
    settings,
    folder: () => {
      const v = settings()
      return v['tickets.folder'] ? expandHome(v['tickets.folder']) : defaultFolder(v)
    },
    installed: skill => installedSkills().some(s => s.id === skill),
  })
  const filed = { store, settings, agents: () => agentsOf(ctx), closable, close, now: Date.now, log: ctx.log }
  return {
    drafts,
    jobs: [
      { name: 'close filed writers', everyMs: CLOSE_TICK_MS, run: () => closeFiledWriters(filed) },
      { name: 'wake draft writers', everyMs: NOTES_TICK_MS, run: drafts.wakeWriters },
    ],
  }
}

export function noteReady(ctx: Context, d: Draft, caller: Agent): void {
  try {
    writeNote('Ticket draft ready to review', current(d)?.title ?? d.id, { session: caller.id, pane: caller.pane?.pane ?? '', pid: caller.pid })
  } catch (err) {
    ctx.log.warn('draft note not written', { id: d.id, err: errorMessage(err) })
  }
}
