import { basename } from 'node:path'

import type { Agent } from '../../agents/classify.ts'
import { TABS_SOCKET } from '../../core/paths.ts'
import { t } from '../../core/text.ts'
import type { Link } from './links.ts'

export type Section = 'you' | 'broke' | 'work' | 'watch' | 'done'

export const ACTIONS = ['allow', 'deny', 'go', 'dismiss', 'post', 'push', 'run', 'approve', 'retry', 'move', 'again', 'skip', 'edit', 'review'] as const
export type Action = (typeof ACTIONS)[number]

export type Row = {
  section: Section
  glyph: string
  id: string
  agent: string
  title: string
  meta: string
  since: number
  actions: Action[]
}
export type MonitorRow = Row & { link: Link | null }
export type ApprovalRow = Row & { kind: string; approval: string; link: Link | null; preview?: string }

export const row = (
  section: Section,
  glyph: string,
  id: string,
  agent: Pick<Agent, 'id'> | null | undefined,
  title: string,
  meta: string,
  since: number,
  actions: Action[],
): Row => ({ section, glyph, id, agent: agent?.id ?? '', title, meta, since, actions })

export const where = (a: Pick<Agent, 'pane' | 'kind'>): string =>
  a.pane ? t('tray.where.tab', { tab: a.pane.tab }) : t(a.kind === 'bg' ? 'tray.where.background' : 'tray.where.terminal')
export const place = (a: Pick<Agent, 'repo' | 'worktree'>): string => (a.worktree ? `${a.repo} ⑂ ${a.worktree}` : a.repo)
export const asker = (a: Pick<Agent, 'repo' | 'worktree' | 'pane' | 'kind' | 'via'>): string =>
  [place(a), where(a), a.via && t('tray.where.via', { name: a.via })].filter(Boolean).join(' · ')

const onTabs = (tmux: unknown): boolean => typeof tmux !== 'string' || !tmux || basename(tmux.split(',')[0] ?? '') === TABS_SOCKET

export const agentOf = <A extends Pick<Agent, 'id' | 'pane'>>(agents: readonly A[], session = '', pane = '', tmux = ''): A | undefined =>
  agents.find(x => session && x.id === session) ?? (onTabs(tmux) ? agents.find(x => pane && x.pane?.pane === pane) : undefined)
