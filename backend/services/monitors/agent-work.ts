import { isWatcher } from '../../agents/board.ts'
import type { Agent } from '../../agents/classify.ts'
import type { Proposal } from '../../agents/proposals.ts'
import { type AgentPr, type PrsOf, checkoutRemotes, prsOfAgent, withOpened } from '../../clients/forge/agent-prs.ts'
import type { HostResult } from '../../clients/forge/prs.ts'
import { reviewUrl } from './families.ts'
import { isOpeningPr } from './opening.ts'
import type { Opened } from '../../clients/forge/opened.ts'

export type AgentPrsWorld = {
  hosts: () => readonly HostResult[]
  openedBy: (session: string) => readonly Opened[]
  reviewedBy: (a: Agent) => readonly string[]
  proposals: () => readonly Proposal[]
}

export type AgentPrs = {
  prsOf: PrsOf
  listedPrsOf: PrsOf
  workPrsOf: (a: Agent) => AgentPr[]
  prOf: (url: string) => AgentPr | null
  isOpeningPr: (a: Pick<Agent, 'id'>) => boolean
}

export function agentPrs({ hosts, openedBy, reviewedBy, proposals }: AgentPrsWorld): AgentPrs {
  const remotes = checkoutRemotes()
  const urlsOf = (id: string): string[] => openedBy(id).map(o => o.url)
  const prsOf: PrsOf = a => prsOfAgent(a, hosts(), remotes)
  return {
    prsOf,
    listedPrsOf: a => withOpened(prsOf(a), urlsOf(a.id), hosts()),
    workPrsOf: a => withOpened(prsOfAgent(a, hosts(), remotes, p => p.mine && !isWatcher(a)), [...urlsOf(a.id), reviewUrl(a.prompt), ...reviewedBy(a)].filter(Boolean), hosts()),
    prOf: url => withOpened([], [url], hosts())[0] ?? null,
    isOpeningPr: a => isOpeningPr(a.id, proposals(), openedBy(a.id), hosts()),
  }
}
