import type { Agent } from '../agents/classify.ts'
import type { Proposal } from '../agents/proposals.ts'
import { agentOf, sessionOf } from '../agents/owner.ts'
import { Problem } from './http.ts'

export const CALLER_HEADER = 'dominus-caller'

export const unknownCaller = (detail: string): Problem => new Problem(403, 'unknown-caller', 'This token must name an agent Dominus is watching', detail)

export function neededCaller(scope: string, caller: Agent | null): Agent | null {
  if (scope === 'propose' && !caller) throw new Problem(403, 'unknown-caller', 'Only an agent does this', 'Only the MCP server’s token names an agent')
  return caller
}

export function callerPidOf(header: string | string[] | undefined): number {
  const value = Array.isArray(header) ? header[0] : header
  if (!value || !/^[1-9][0-9]{0,9}$/.test(value.trim())) throw unknownCaller('Send Dominus-Caller: the pid of the agent process this server serves')
  return Number(value.trim())
}

export function callerOf(header: string | string[] | undefined, agents: readonly Agent[]): Agent {
  const pid = callerPidOf(header)
  const found = agents.filter(a => !a.stopped && a.pid === pid)
  if (found.length !== 1) throw unknownCaller(found.length ? `More than one agent has pid ${pid}` : `No agent Dominus watches has pid ${pid}`)
  return found[0]
}

export const ownsProposal = (caller: Pick<Agent, 'id'>, p: Pick<Proposal, 'claude_session' | 'pane' | 'tmux'>, agents: readonly Agent[]): boolean => sessionOf(p, agents)?.id === caller.id
export const ownsNote = (caller: Pick<Agent, 'id'>, n: { session: string; pane: string; tmux?: string }, agents: readonly Agent[]): boolean => agentOf(agents, n.session, n.pane, n.tmux)?.id === caller.id
