import { isWatcher } from '../../agents/board.ts'
import type { Agent } from '../../agents/classify.ts'
import { idsOf } from '../../agents/owner.ts'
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
  isOpeningPr: (a: Pick<Agent, 'id' | 'formerIds'>) => boolean
}

export function agentPrs({ hosts, openedBy, reviewedBy, proposals }: AgentPrsWorld): AgentPrs {
  const remotes = checkoutRemotes()
  const openedOf = (a: Pick<Agent, 'id' | 'formerIds'>): Opened[] => idsOf(a).flatMap(openedBy)
  const urlsOf = (a: Pick<Agent, 'id' | 'formerIds'>): string[] => openedOf(a).map(o => o.url)
  const prsOf: PrsOf = a => prsOfAgent(a, hosts(), remotes)
  return {
    prsOf,
    listedPrsOf: a => withOpened(prsOf(a), urlsOf(a), hosts()),
    workPrsOf: a => withOpened(prsOfAgent(a, hosts(), remotes, p => p.mine && !isWatcher(a)), [...urlsOf(a), reviewUrl(a), ...reviewedBy(a)].filter(Boolean), hosts()),
    prOf: url => withOpened([], [url], hosts())[0] ?? null,
    isOpeningPr: a => isOpeningPr(a, proposals(), openedOf(a), hosts()),
  }
}
