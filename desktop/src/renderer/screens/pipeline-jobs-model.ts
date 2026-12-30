const GITHUB = 'gh'

export const JobState = { Running: 'running', Success: 'success', Failed: 'failed', Canceled: 'canceled', Skipped: 'skipped', Manual: 'manual', Pending: 'pending', Waiting: 'waiting' } as const
export type JobState = (typeof JobState)[keyof typeof JobState]
export const JobCan = { Run: 'run', Retry: 'retry', Later: 'later', Again: 'again', Cancel: 'cancel' } as const
export type JobCan = (typeof JobCan)[keyof typeof JobCan]

export type Job = {
  id: string
  name: string
  stage: string
  state: JobState
  isOptional: boolean
  env: string
  startedAt: number
  seconds: number
  url: string
  gateKey: string
  isProduction: boolean
  steps: { name: string; state: JobState }[]
  can: JobCan | null
  scheduled: string | null
}
export type JobList = { key: string; isLive: boolean; canCancel: boolean; canRetryAll: boolean; jobs: Job[] }
export type Group = { name: string; jobs: Job[]; passed: number }
export type Ask = { gate?: string; job?: string }

type Named = { forge: string; project: string; ref: string; prRef?: string; name?: string; number?: number }

export const repoOf = (p: Pick<Named, 'project'>): string => p.project.split('/').at(-1) ?? p.project
export const refOf = (p: Pick<Named, 'ref' | 'prRef'>): string => p.prRef || p.ref
export const numberOf = (p: Pick<Named, 'name' | 'number'>): string => [p.name, p.number ? `#${p.number}` : ''].filter(Boolean).join(' ')

export const idOf = (j: Pick<Job, 'stage' | 'name'>): string => `${j.stage}\t${j.name}`

const URGENT: readonly JobState[] = [JobState.Failed, JobState.Manual, JobState.Running, JobState.Pending, JobState.Canceled, JobState.Waiting, JobState.Success, JobState.Skipped]
const byUrgency = (a: Job, b: Job): number => URGENT.indexOf(a.state) - URGENT.indexOf(b.state)

export function groupsOf(jobs: readonly Job[]): Group[] {
  const out = new Map<string, Job[]>()
  for (const j of jobs) out.set(j.stage, [...(out.get(j.stage) ?? []), j])
  return [...out].map(([stage, list]) => ({ name: stage || 'Jobs', jobs: [...list].sort(byUrgency), passed: list.filter(j => j.state === JobState.Success).length }))
}

const FIRST: readonly ((j: Job) => boolean)[] = [
  j => j.state === JobState.Failed && !j.isOptional,
  j => j.state === JobState.Manual && !j.isOptional,
  j => j.state === JobState.Running,
  j => j.state === JobState.Failed || j.state === JobState.Manual,
]
export function firstOf(jobs: readonly Job[]): Job | undefined {
  for (const is of FIRST) {
    const hit = jobs.find(is)
    if (hit) return hit
  }
  return jobs[0]
}

export const ACTIONS: Record<JobCan, { short: string; full: string; isHot?: boolean }> = {
  run: { short: 'Run', full: 'Run', isHot: true },
  retry: { short: 'Retry', full: 'Retry' },
  later: { short: 'Retry', full: 'Retry when the run ends' },
  again: { short: 'Again', full: 'Run again' },
  cancel: { short: 'Cancel', full: 'Cancel job' },
}
const IN_LIST: ReadonlySet<JobCan | null> = new Set([JobCan.Run, JobCan.Retry, JobCan.Later])
export const isInList = (j: Job): boolean => !!j.scheduled || IN_LIST.has(j.can)
export const mustAsk = (j: Job): boolean => j.isProduction && j.can !== null && j.can !== JobCan.Cancel
export const questionOf = (j: Job): string => (mustAsk(j) ? `${j.can} ${j.id}` : '')

export function wordOf(j: Job): string {
  if (j.scheduled) return 'retries when the run ends'
  return { running: 'running', success: 'passed', failed: 'failed', canceled: 'canceled', skipped: 'skipped', manual: 'waits for you', pending: 'queued', waiting: 'not started' }[j.state]
}

export function span(seconds: number): string {
  const s = Math.round(seconds)
  if (s < 60) return `${s}s`
  const m = Math.floor(s / 60)
  return m < 60 ? `${m}m ${String(s % 60).padStart(2, '0')}s` : `${Math.floor(m / 60)}h ${String(m % 60).padStart(2, '0')}m`
}

export function timeOf(j: Job, now: number): string {
  if (j.state === JobState.Running && j.startedAt) return span(Math.max(0, now - j.startedAt) / 1000)
  return j.seconds ? span(j.seconds) : ''
}

export function noLogText(j: Job, forge: string): string {
  if (j.state === JobState.Manual) return 'No log yet. It starts when the job runs.'
  if (j.state === JobState.Waiting || j.state === JobState.Pending) return 'No log yet. This job hasn’t started.'
  if (j.state === JobState.Skipped) return 'This job was skipped.'
  if (j.state === JobState.Running) return forge === GITHUB ? 'GitHub shows the log once the job ends.' : 'Waiting for the first line…'
  return 'This job has no log.'
}
