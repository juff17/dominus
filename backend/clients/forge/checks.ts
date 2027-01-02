import { list } from '../../core/coerce.ts'
import { type JsonRecord, isRecord, num, rec, str } from '../../core/json.ts'
import { JobState, githubJobState, gitlabJobState } from './pipelines.ts'
import { type Tally, tallyOf } from './tally.ts'

const PipelineState = { Passed: 'passed', Failed: 'failed', Running: 'running', Pending: 'pending', Manual: 'manual', Canceled: 'canceled', None: 'none' } as const
type PipelineState = (typeof PipelineState)[keyof typeof PipelineState]
export type Pipeline = { state: PipelineState; job: string; done: number; total: number; tally?: Tally }

const nodes = (v: unknown): JsonRecord[] => list(rec(v).nodes).filter(isRecord)

const NO_PIPELINE: Pipeline = { state: PipelineState.None, job: '', done: 0, total: 0 }

type Check = { id: number; name: string; state: JobState; done: boolean; bad: boolean; waiting: boolean; canceled: boolean }

function githubCheck(n: JsonRecord): Check {
  if (n.__typename === 'StatusContext' || 'context' in n) {
    const state = str(n.state)
    return {
      id: 0,
      name: str(n.context),
      state: state === 'SUCCESS' ? JobState.Success : state === 'PENDING' || state === 'EXPECTED' ? JobState.Pending : JobState.Failed,
      done: state !== 'PENDING' && state !== 'EXPECTED',
      bad: state === 'FAILURE' || state === 'ERROR',
      waiting: false,
      canceled: false,
    }
  }
  const status = str(n.status)
  const conclusion = str(n.conclusion)
  return {
    id: num(n.databaseId),
    name: str(n.name),
    state: githubJobState(status.toLowerCase(), conclusion.toLowerCase()),
    done: status === 'COMPLETED',
    bad: ['FAILURE', 'TIMED_OUT', 'STARTUP_FAILURE'].includes(conclusion),
    waiting: status === 'WAITING' || conclusion === 'ACTION_REQUIRED',
    canceled: conclusion === 'CANCELLED',
  }
}

export const withoutReplaced = <C extends { id: unknown; name: string }>(all: readonly C[], isCanceled: (c: C) => boolean): C[] => all.filter(c => !isCanceled(c) || !all.some(o => o.name === c.name && num(o.id) > num(c.id)))

export function githubPipeline(rollup: unknown): Pipeline {
  if (!isRecord(rollup)) return NO_PIPELINE
  const checks = withoutReplaced(nodes(rollup.contexts).map(githubCheck), c => c.canceled)
  const read = githubRollup(rollup, checks)
  return checks.length ? { ...read, tally: tallyOf(checks) } : read
}

function githubRollup(rollup: JsonRecord, checks: readonly Check[]): Pipeline {
  const total = checks.length
  const done = checks.filter(c => c.done).length
  const failed = checks.find(c => c.bad)
  if (failed) return { state: PipelineState.Failed, job: failed.name, done, total }
  const waiting = checks.find(c => c.waiting)
  if (waiting) return { state: PipelineState.Manual, job: waiting.name, done, total }
  if (done < total) return { state: PipelineState.Running, job: '', done, total }
  if (checks.some(c => c.canceled)) return { state: PipelineState.Canceled, job: '', done, total }
  if (total) return { state: PipelineState.Passed, job: '', done, total }
  return str(rollup.state) === 'PENDING' ? { state: PipelineState.Pending, job: '', done, total } : NO_PIPELINE
}

const GL_RUNNING = new Set(['running', 'pending', 'created', 'preparing', 'waiting_for_resource', 'waiting_for_callback', 'scheduled'])
const GL_DONE = new Set(['success', 'failed', 'canceled'])

type GitlabJob = { name: string; status: string; state: JobState; optional: boolean }

export function gitlabPipeline(pipeline: unknown, jobs: unknown): Pipeline {
  if (!isRecord(pipeline)) return NO_PIPELINE
  const all = list(jobs)
    .filter(isRecord)
    .map((j): GitlabJob => ({ name: str(j.name), status: str(j.status), state: gitlabJobState(str(j.status)), optional: j.allow_failure === true }))
  const read = gitlabStatus(str(pipeline.status), all)
  return all.length ? { ...read, tally: tallyOf(all) } : read
}

function gitlabStatus(status: string, all: readonly GitlabJob[]): Pipeline {
  const counted = all.filter(j => j.status !== 'manual' && j.status !== 'skipped')
  const done = counted.filter(j => GL_DONE.has(j.status)).length
  const total = counted.length
  if (status === 'success') return { state: PipelineState.Passed, job: '', done, total }
  if (status === 'failed') {
    const job = all.find(j => j.status === 'failed' && !j.optional) ?? all.find(j => j.status === 'failed')
    return { state: PipelineState.Failed, job: job?.name ?? '', done, total }
  }
  if (status === 'canceled' || status === 'canceling') return { state: PipelineState.Canceled, job: '', done, total }
  const manual = all.find(j => j.status === 'manual')
  if (status === 'manual' || (manual && !all.some(j => j.status === 'running'))) return { state: PipelineState.Manual, job: manual?.name ?? '', done, total }
  if (status === 'running') return { state: PipelineState.Running, job: '', done, total }
  if (GL_RUNNING.has(status)) return { state: PipelineState.Pending, job: '', done, total }
  return NO_PIPELINE
}
