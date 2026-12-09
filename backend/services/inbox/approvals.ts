import type { Agent } from '../../agents/classify.ts'
import { type Proposal, type ProposalCommit, editable } from '../../agents/proposals.ts'
import { oneLine } from '../../core/plain.ts'
import { t } from '../../core/text.ts'
import { proposalLink } from './links.ts'
import { type Action, type ApprovalRow, type Row, agentOf, row } from './rows.ts'

// A notice has nothing to approve: its one answer is to dismiss it.
export const APPROVE = { reply: 'post', comment: 'post', general: 'post', jira: 'post', push: 'push', open: 'push', manual: 'run', deploy: 'approve', retry: 'retry', move: 'move', notice: 'dismiss' } as const satisfies Record<string, Action>
// A proposal file may hold a kind the tray doesn't know yet.
export type ProposalKind = keyof typeof APPROVE
const isKind = (kind: string): kind is ProposalKind => Object.hasOwn(APPROVE, kind)
// A notice's dismiss settles nothing, so it isn't one.
export const APPROVE_ACTIONS: ReadonlySet<string> = new Set<Action>([...Object.values(APPROVE).filter(a => a !== 'dismiss'), 'again'])
const GLYPH: Record<ProposalKind, string> = { reply: '↩', comment: '✎', general: '✎', jira: '✎', push: '↑', open: '↑', manual: '▶', deploy: '▶', retry: '✗', move: '⇅', notice: '!' }
export const glyphOf = (kind: string): string => (isKind(kind) ? GLYPH[kind] : '▲')
// The longest reply the inbox's three-line preview shows whole.
export const PREVIEW_MOST = 200

export const sessionOf = <A extends Pick<Agent, 'id' | 'pane'>>(p: Pick<Proposal, 'claude_session' | 'pane' | 'tmux'>, agents: readonly A[]): A | undefined =>
  agentOf(agents, p.claude_session, p.pane, p.tmux)

const lines = (commits: readonly ProposalCommit[] = [], key: 'added' | 'removed') => commits.reduce((n, c) => n + (c[key] ?? 0), 0)

const DETAIL: Record<ProposalKind, (p: Proposal) => string[]> = {
  reply: () => [t('tray.approval.reply')],
  comment: () => [t('tray.approval.comment')],
  general: () => [t('tray.approval.general')],
  jira: p => [t('tray.approval.jira', { n: p.images?.length ?? 0 })],
  push: p => [`${p.local} → ${p.remote ? `${p.remote}/` : ''}${p.branch}`, `+${lines(p.commits, 'added')} −${lines(p.commits, 'removed')}`],
  open: p => [t('tray.approval.open', { branch: p.branch ?? '', base: p.base ?? '' }), `+${lines(p.commits, 'added')} −${lines(p.commits, 'removed')}`],
  manual: p => [p.job?.stage ? t('tray.approval.stage', { stage: p.job.stage }) : t('tray.approval.manualJob')],
  deploy: () => [t('tray.approval.deployment')],
  retry: p => [p.job?.reason || t('tray.approval.flaky')],
  move: p => [t('tray.approval.onto', { sha: String(p.onto ?? '').slice(0, 7) })],
  notice: p => [t(p.category === 'released' ? 'tray.approval.notice.released' : 'tray.approval.notice.setting', { cause: oneLine(p.cause ?? '') })],
}

const OWN_ACTIONS: Record<ProposalKind, Action[]> = {
  reply: ['post', 'edit', 'skip'],
  comment: ['post', 'edit', 'skip'],
  general: ['post', 'edit', 'skip'],
  jira: ['post', 'edit', 'skip'],
  push: ['push', 'review', 'go'],
  open: ['review', 'go'],
  retry: ['retry', 'go'],
  manual: [APPROVE.manual, 'skip'],
  deploy: [APPROVE.deploy, 'skip'],
  move: [APPROVE.move, 'skip'],
  notice: ['dismiss', 'go'],
}

// The tray approves only what it shows whole: a reply short enough for its
// preview, and a push that takes nothing off the branch. Anything else opens
// in Monitors' approvals panel first.
function ownActions(p: Proposal, buttons: boolean): Action[] {
  if (!buttons) return ['review', 'go']
  const whole = String(p.body ?? '').length <= PREVIEW_MOST && !/\n/.test(p.body ?? '')
  if (editable(p) && !whole) return ['review', 'skip']
  if (p.kind === 'push' && p.removes?.length) return ['review', 'go']
  return isKind(p.kind) ? [...OWN_ACTIONS[p.kind]] : ['review', 'skip']
}

const actionsOf = (p: Proposal, hasSession: boolean, buttons: boolean): Action[] => ownActions(p, buttons).filter(x => hasSession || x !== 'go')

// Approved and handed back: its session does it now, so it waits on the
// session, not on you. A Working row with nothing to settle (no `approval`),
// which a dismiss only hides while its session lives, as other agents' rows.
export function handedRow(p: Proposal, agents: readonly Agent[]): Row {
  const a = sessionOf(p, agents)
  const where = `${p.pr?.repo ?? ''} ${p.pr?.ref ?? ''}`.trim()
  // With no session known a dismiss would hide nothing: it goes with the
  // orphan sweep.
  const actions: Action[] = a ? ['go', 'dismiss'] : []
  const meta = [where, p.result?.message ?? t('tray.approval.handedMeta')].filter(Boolean).join(' · ')
  return row('work', '↩', `ah:${a?.id ?? ''}:${p.id}`, a, t('tray.approval.handed', { title: p.title ?? p.kind }), meta, p.result?.at ?? p.at ?? 0, actions)
}

export function approvalRow(p: Proposal, agents: readonly Agent[], buttons = true): ApprovalRow {
  const a = sessionOf(p, agents)
  const where = `${p.pr?.repo ?? ''} ${p.pr?.ref ?? ''}`.trim()
  const base = { kind: p.kind, approval: p.id, link: proposalLink(p) }
  if (p.status === 'failed') {
    const actions: Action[] = [...(buttons ? (['again'] as const) : []), ...(a ? (['go'] as const) : []), 'dismiss']
    const title = t('tray.approval.failed', { title: p.title ?? '' })
    return { ...row('broke', '✗', `af:${p.id}`, a, title, `${where} · ${p.result?.message ?? ''}`, p.result?.at ?? p.at ?? 0, actions), ...base }
  }
  const detail = isKind(p.kind) ? DETAIL[p.kind](p) : []
  if (p.removes?.length) detail.push(t('tray.approval.replaces', { n: p.removes.length }))
  const title = p.kind === 'retry' ? t('tray.approval.retryTitle', { name: p.job?.name ?? '' }) : (p.title ?? '')
  const glyph = glyphOf(p.kind)
  return {
    ...row(p.kind === 'retry' || p.kind === 'notice' ? 'broke' : 'you', glyph, `a:${p.id}`, a, title, [where, ...detail].join(' · '), p.at ?? 0, actionsOf(p, Boolean(a), buttons)),
    ...base,
    preview: editable(p) ? (p.body ?? '') : '',
  }
}
