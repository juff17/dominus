import { basename } from 'node:path'

import type { Agent } from './classify.ts'
import type { Proposal } from './proposals.ts'
import { TABS_SOCKET } from '../core/paths.ts'

const onTabs = (tmux: unknown): boolean => typeof tmux !== 'string' || !tmux || basename(tmux.split(',')[0] ?? '') === TABS_SOCKET

export type Known = Pick<Agent, 'id' | 'formerIds'>

export const idsOf = (a: Known): string[] => [...(a.formerIds ?? []), a.id]
export const isIdOf = (a: Known, session: string | undefined): boolean => Boolean(session) && idsOf(a).some(id => id === session)
export const byId = <A extends Known>(agents: readonly A[], session: string | undefined): A | undefined => agents.find(a => session && a.id === session) ?? agents.find(a => isIdOf(a, session))

export const agentOf = <A extends Known & Pick<Agent, 'pane'>>(agents: readonly A[], session = '', pane = '', tmux = ''): A | undefined =>
  byId(agents, session) ?? (onTabs(tmux) ? agents.find(x => pane && x.pane?.pane === pane) : undefined)

export const sessionOf = <A extends Known & Pick<Agent, 'pane'>>(p: Pick<Proposal, 'claude_session' | 'pane' | 'tmux'>, agents: readonly A[]): A | undefined =>
  agentOf(agents, p.claude_session, p.pane, p.tmux)
