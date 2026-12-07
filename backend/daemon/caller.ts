// Who a caller-bound request is from (auth.ts): the agent whose Claude Code
// process the Dominus MCP server serves, named by its pid in Dominus-Caller.
// Such a request sees and changes only that agent's proposals and notes:
// another agent's is left out of a list, and asked for by id it's a 404, as
// if it weren't there.

import type { Agent } from '../agents/classify.ts'
import type { Proposal } from '../agents/proposals.ts'
import { sessionOf } from '../services/inbox/approvals.ts'
import type { Note } from '../services/inbox/items.ts'
import { agentOf } from '../services/inbox/rows.ts'
import type { Snapshot } from '../services/snapshot.ts'
import { Problem } from './http.ts'

export const CALLER_HEADER = 'dominus-caller'

const unknownCaller = (detail: string): Problem => new Problem(403, 'unknown-caller', 'This token must name an agent Dominus is watching', detail)

// The one running agent whose Claude Code process has that pid. Two would be
// a watch that can't tell them apart, and neither may speak for the other.
export function callerOf(header: string | string[] | undefined, agents: readonly Agent[]): Agent {
  const value = Array.isArray(header) ? header[0] : header
  if (!value || !/^[1-9][0-9]{0,9}$/.test(value.trim())) throw unknownCaller('Send Dominus-Caller: the pid of the Claude Code process this server serves')
  const pid = Number(value.trim())
  const found = agents.filter(a => !a.stopped && a.pid === pid)
  if (found.length !== 1) throw unknownCaller(found.length ? `More than one agent has pid ${pid}` : `No agent Dominus watches has pid ${pid}`)
  return found[0]
}

// A proposal's or a note's agent, as the tray finds it: by its session, else
// by its pane on the tab server.
export const ownsProposal = (caller: Pick<Agent, 'id'>, p: Pick<Proposal, 'claude_session' | 'pane' | 'tmux'>, agents: readonly Agent[]): boolean => sessionOf(p, agents)?.id === caller.id
export const ownsNote = (caller: Pick<Agent, 'id'>, n: Pick<Note, 'session' | 'pane' | 'tmux'>, agents: readonly Agent[]): boolean => agentOf(agents, n.session, n.pane, n.tmux)?.id === caller.id

// The snapshot a caller sees: every agent and count, but only its own
// proposals and notes. The summaries already say whose each is.
export function callerSnapshot(s: Snapshot, caller: Pick<Agent, 'id'>, agents: readonly Agent[]): Snapshot {
  return {
    ...s,
    proposals: s.proposals.filter(p => p.agentId === caller.id),
    handed: s.handed.filter(p => p.agentId === caller.id),
    notes: s.notes.filter(n => ownsNote(caller, n, agents)),
  }
}
