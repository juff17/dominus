import type { Agent } from '../agents/classify.ts'
import type { Proposal } from '../agents/proposals.ts'
import type { Note } from '../services/notes.ts'
import { agentOf, sessionOf } from '../services/owner.ts'
import type { Snapshot } from '../services/snapshot.ts'
import { Problem } from './http.ts'

export const CALLER_HEADER = 'dominus-caller'

export const unknownCaller = (detail: string): Problem => new Problem(403, 'unknown-caller', 'This token must name an agent Dominus is watching', detail)

export function callerPidOf(header: string | string[] | undefined): number {
  const value = Array.isArray(header) ? header[0] : header
  if (!value || !/^[1-9][0-9]{0,9}$/.test(value.trim())) throw unknownCaller('Send Dominus-Caller: the pid of the Claude Code process this server serves')
  return Number(value.trim())
}

export function callerOf(header: string | string[] | undefined, agents: readonly Agent[]): Agent {
  const pid = callerPidOf(header)
  const found = agents.filter(a => !a.stopped && a.pid === pid)
  if (found.length !== 1) throw unknownCaller(found.length ? `More than one agent has pid ${pid}` : `No agent Dominus watches has pid ${pid}`)
  return found[0]
}

export const ownsProposal = (caller: Pick<Agent, 'id'>, p: Pick<Proposal, 'claude_session' | 'pane' | 'tmux'>, agents: readonly Agent[]): boolean => sessionOf(p, agents)?.id === caller.id
export const ownsNote = (caller: Pick<Agent, 'id'>, n: Pick<Note, 'session' | 'pane' | 'tmux'>, agents: readonly Agent[]): boolean => agentOf(agents, n.session, n.pane, n.tmux)?.id === caller.id

export function callerSnapshot(s: Snapshot, caller: Pick<Agent, 'id'>, agents: readonly Agent[]): Snapshot {
  return {
    ...s,
    proposals: s.proposals.filter(p => p.agentId === caller.id),
    handed: s.handed.filter(p => p.agentId === caller.id),
    notes: s.notes.filter(n => ownsNote(caller, n, agents)),
    untrusted: [],
  }
}
