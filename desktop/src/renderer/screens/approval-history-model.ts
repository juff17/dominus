import { timeOf } from '../clock.ts'
import { type NameField, type Work, groupWork } from '../worknames.ts'

export const Outcome = { Done: 'done', Rejected: 'rejected', Failed: 'failed', Handed: 'handed' } as const
export type Outcome = (typeof Outcome)[keyof typeof Outcome]
export const By = { User: 'user', Auto: 'auto', Agent: 'agent' } as const
export type By = (typeof By)[keyof typeof By]
export type SettledApproval = {
  id: string
  kind: string
  outcome: Outcome
  by: By
  proposedAt: number
  settledAt: number
  title: string
  message: string
  url: string
  body: string
  isEdited: boolean
  thread: { author: string; where: string; body: string } | null
  commits: { sha: string; subject: string; added: number; removed: number; isDropped: boolean }[]
  agentId: string | null
  work: Work
}
export type ApprovalPage = { approvals: SettledApproval[]; total: number }

export type Timeline = { key: string; repo: string; name: string; work: Work; events: SettledApproval[]; counts: { outcome: Outcome; n: number }[] }

const ORDER: Outcome[] = [Outcome.Done, Outcome.Rejected, Outcome.Failed, Outcome.Handed]

export const eventKey = (e: SettledApproval): string => `${e.id}:${e.settledAt}`

export function timelines(approvals: readonly SettledApproval[], order: readonly NameField[]): Timeline[] {
  return groupWork(approvals, order)
    .flatMap(g =>
      g.items.map(i => ({
        key: `${g.repo}/${i.key}`,
        repo: g.repo,
        name: i.name || 'Other',
        work: i.work,
        events: [...i.rows].sort((a, b) => b.settledAt - a.settledAt),
        counts: ORDER.map(outcome => ({ outcome, n: i.rows.filter(r => r.outcome === outcome).length })).filter(c => c.n),
      })),
    )
    .sort((a, b) => b.events[0].settledAt - a.events[0].settledAt)
}

const APPROVED: Record<SettledApproval['by'], string> = { user: 'Approved by you', auto: 'Approved by a setting', agent: 'Approved by its agent' }

export function verdictOf(e: Pick<SettledApproval, 'outcome' | 'by'>): string {
  if (e.outcome === Outcome.Rejected) return 'Rejected by you'
  if (e.outcome === Outcome.Failed) return `${APPROVED[e.by]}, then failed`
  if (e.outcome === Outcome.Handed) return `${APPROVED[e.by]}, handed to its session`
  return APPROVED[e.by]
}

const NOT_DONE: Record<string, string> = { push: 'Nothing was pushed.', open: 'Nothing was pushed or opened.', retry: 'The job was not run.', manual: 'The job was not run.', deploy: 'Nothing was deployed.', move: 'The commits stayed where they were.', worktree: 'The worktree was kept.', follow: 'Its monitor ended instead of watching on.' }

export const resultOf = (e: Pick<SettledApproval, 'outcome' | 'kind' | 'message'>): string => (e.outcome === Outcome.Rejected ? (NOT_DONE[e.kind] ?? 'Nothing was posted.') : e.message)

const DAY_MS = 24 * 3600_000
const midnight = (ms: number): number => new Date(ms).setHours(0, 0, 0, 0)

export function whenOf(ms: number, now = Date.now(), locale?: string): string {
  const at = new Date(ms)
  const time = timeOf(ms)
  const days = Math.round((midnight(now) - midnight(ms)) / DAY_MS)
  if (days <= 0) return `Today ${time}`
  const day = days < 7 ? at.toLocaleDateString(locale, { weekday: 'short' }) : at.toLocaleDateString(locale, { month: 'short', day: 'numeric' })
  return `${day} ${time}`
}
