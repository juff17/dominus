// A proposal's title in three parts, so a glance at Approvals finds what it's
// about and what it does: the subject (the ticket key in its branch's name,
// else the branch, else the PR), the action (one word or two per kind, a
// push's by why it pushes) and the detail. `title` is the three joined, for
// whatever shows one line (the tray, a note, an older client).

import { rec, str } from '../../core/json.ts'
import { api } from '../../core/forge.ts'
import { type Caller, call, log, parseUrl, proj } from './forge.ts'

export type Headline = { subject: string; action: string; detail: string }

// A Jira-style key in the branch's name, as ticket-work names its branches:
// TB-39-dominus-start-a-read-only, jl/ENG-412. Capitals only, so a branch
// like release-2026 isn't read as a ticket.
const TICKET = /(?:^|[/_-])([A-Z][A-Z0-9]+-\d+)(?=$|[/_.-])/
export const ticketIn = (branch: string): string => TICKET.exec(branch)?.[1] ?? ''

export const subjectOf = (branch: string, pr: { repo?: string; ref?: string }): string => ticketIn(branch) || branch || `${pr.repo ?? ''} ${pr.ref ?? ''}`.trim()

export const titleOf = (h: Headline): string => `${h.subject} · ${h.action}${h.detail ? `: ${h.detail}` : ''}`

// What a builder returns: the parts, and the title made of them.
export const headed = (h: Headline): Headline & { title: string } => ({ ...h, title: titleOf(h) })

// Why a push pushes, as its agent says: CI it fixes, review it addresses,
// or other work. Left out, it's other work. A rebase is told from git.
export const PUSH_REASONS = ['ci', 'review', 'work'] as const
export type PushReason = (typeof PUSH_REASONS)[number]
const ALONE: Record<PushReason, string> = { ci: 'Fix CI', review: 'Address review', work: 'Push' }
const AFTER_REBASE: Record<PushReason, string> = { ci: 'fix CI', review: 'address review', work: 'push' }

const commits = (n: number, what = 'commit'): string => `${n} ${what}${n !== 1 ? 's' : ''}`

// A push's action and detail. `base` is how many of the base's new commits
// it rebases onto (0: no rebase), `fresh` how many of its commits are new
// rather than its old ones rebased, `onto` the base's name when known.
export function pushHeadline(o: { subject: string; reason: PushReason; n: number; base: number; fresh: number; onto: string }): Headline {
  const where = `onto ${o.onto || 'its base'} (+${o.base})`
  if (!o.base) return { subject: o.subject, action: ALONE[o.reason], detail: commits(o.n) }
  if (!o.fresh) return { subject: o.subject, action: 'Rebase', detail: `${where}, ${commits(o.n)}` }
  return { subject: o.subject, action: `Rebase + ${AFTER_REBASE[o.reason]}`, detail: `${commits(o.fresh, 'new commit')}, ${where}` }
}

// The PR's or MR's own branch, for a proposal whose agent didn't save it:
// one call to the forge. Unread, the subject falls back to the PR.
export async function prBranch(cx: Caller, url: string): Promise<string> {
  const { repo: f, number } = parseUrl(url)
  try {
    const pr = rec(await api(call(cx), f, f.kind === 'github' ? `repos/${f.project}/pulls/${number}` : `${proj(f)}/merge_requests/${number}`))
    return f.kind === 'github' ? str(rec(pr.head).ref) : str(pr.source_branch)
  } catch (err) {
    log.warn('pr branch unread', { url, err })
    return ''
  }
}
