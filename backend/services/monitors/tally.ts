import type { JobState } from './pipelines.ts'

export const TALLIED = ['passed', 'failed', 'running', 'manual', 'waiting', 'canceled'] as const
export type Tallied = (typeof TALLIED)[number]
export type Tally = Record<Tallied, number> & { job: string }

const COUNTED: Record<JobState, Tallied | null> = { success: 'passed', failed: 'failed', running: 'running', manual: 'manual', pending: 'waiting', waiting: 'waiting', canceled: 'canceled', skipped: null }
const URGENT: readonly Tallied[] = ['failed', 'manual', 'running', 'canceled', 'waiting', 'passed']

export const noTally = (): Tally => ({ passed: 0, failed: 0, running: 0, manual: 0, waiting: 0, canceled: 0, job: '' })
export const topOf = (t: Tally): Tallied | null => URGENT.find(s => t[s] > 0) ?? null

export function tallyOf(jobs: readonly { name: string; state: JobState; optional?: boolean }[]): Tally {
  const t = noTally()
  const first: Partial<Record<Tallied, string>> = {}
  for (const j of jobs) {
    const s = j.state === 'failed' && j.optional ? null : COUNTED[j.state]
    if (!s) continue
    t[s]++
    first[s] ??= j.name
  }
  const top = topOf(t)
  return { ...t, job: (top && top !== 'passed' && first[top]) || '' }
}
