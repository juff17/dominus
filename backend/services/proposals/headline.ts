import { rec, str } from '../../core/json.ts'
import { ForgeKind, api } from '../../core/forge.ts'
import { prLabel } from '../../core/pr-label.ts'
import { type Caller, call, log, parseUrl, proj } from './forge.ts'
import type { PrInfo } from './types.ts'

export type Headline = { subject: string; action: string; detail: string }

const TICKET = /(?:^|[/_-])([A-Z][A-Z0-9]+-\d+)(?=$|[/_.-])/
export const ticketIn = (branch: string): string => TICKET.exec(branch)?.[1] ?? ''

export const subjectOf = (branch: string, pr: { repo?: string; ref?: string }): string => ticketIn(branch) || branch || `${pr.repo ?? ''} ${prLabel(pr.ref ?? '')}`.trim()

export const titleOf = (h: Headline): string => `${h.subject} · ${h.action}${h.detail ? `: ${h.detail}` : ''}`

export const headed = (h: Headline): Headline & { title: string } => ({ ...h, title: titleOf(h) })

export const PushReason = { Ci: 'ci', Review: 'review', Work: 'work' } as const
export type PushReason = (typeof PushReason)[keyof typeof PushReason]
export const PUSH_REASONS: readonly PushReason[] = Object.values(PushReason)
const ALONE: Record<PushReason, string> = { ci: 'Fix CI', review: 'Address review', work: 'Push' }
const AFTER_REBASE: Record<PushReason, string> = { ci: 'fix CI', review: 'address review', work: 'push' }

const commits = (n: number, what = 'commit'): string => `${n} ${what}${n !== 1 ? 's' : ''}`

export function pushHeadline(o: { subject: string; reason: PushReason; n: number; base: number; fresh: number; onto: string; conflict?: boolean }): Headline {
  const where = `onto ${o.onto || 'its base'} (+${o.base})${o.conflict ? ', conflicts resolved' : ''}`
  if (!o.base && !o.n) return { subject: o.subject, action: 'Update description', detail: '' }
  if (!o.base) return { subject: o.subject, action: ALONE[o.reason], detail: commits(o.n) }
  if (!o.fresh) return { subject: o.subject, action: 'Rebase', detail: `${where}, ${commits(o.n)}` }
  return { subject: o.subject, action: `Rebase + ${AFTER_REBASE[o.reason]}`, detail: `${commits(o.fresh, 'new commit')}, ${where}` }
}

type PrFacts = { branch: string; title: string }

export async function prFacts(cx: Caller, url: string): Promise<PrFacts> {
  const { repo: f, number } = parseUrl(url)
  try {
    const pr = rec(await api(call(cx), f, f.kind === ForgeKind.Github ? `repos/${f.project}/pulls/${number}` : `${proj(f)}/merge_requests/${number}`))
    return { branch: f.kind === ForgeKind.Github ? str(rec(pr.head).ref) : str(pr.source_branch), title: str(pr.title) }
  } catch (err) {
    log.warn('pr facts unread', { url, err })
    return { branch: '', title: '' }
  }
}

const TITLE_TIMEOUT_S = 5

export async function titled({ exec }: Caller, pr: PrInfo): Promise<PrInfo> {
  if (pr.title !== undefined || pr.isPipeline || typeof pr.number !== 'number') return pr
  const cx: Caller = { exec, clock: { left: () => TITLE_TIMEOUT_S, inTime: () => {} } }
  return { ...pr, title: (await prFacts(cx, pr.url)).title }
}
