import { basename } from 'node:path'

import type { Agent } from '../agents/classify.ts'
import type { Proposal } from '../agents/proposals.ts'
import { TABS_SOCKET } from '../core/paths.ts'

const onTabs = (tmux: unknown): boolean => typeof tmux !== 'string' || !tmux || basename(tmux.split(',')[0] ?? '') === TABS_SOCKET

export const agentOf = <A extends Pick<Agent, 'id' | 'pane'>>(agents: readonly A[], session = '', pane = '', tmux = ''): A | undefined =>
  agents.find(x => session && x.id === session) ?? (onTabs(tmux) ? agents.find(x => pane && x.pane?.pane === pane) : undefined)

export const sessionOf = <A extends Pick<Agent, 'id' | 'pane'>>(p: Pick<Proposal, 'claude_session' | 'pane' | 'tmux'>, agents: readonly A[]): A | undefined =>
  agentOf(agents, p.claude_session, p.pane, p.tmux)
