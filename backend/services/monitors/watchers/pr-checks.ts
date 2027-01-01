import { createHash } from 'node:crypto'
import { type Job, UNFINISHED, duration, progress, stages } from './forge.ts'
import { filled, show } from '../../../agents/watching/reply.ts'
import { type Say, type State, once } from '../../../agents/watching/shared.ts'

const Result = { Passed: 'passed', Failed: 'failed', Canceled: 'canceled' } as const
type Result = (typeof Result)[keyof typeof Result]

export type Seen = { sha: string; checks: readonly Job[]; runs_open?: unknown; isFresh: boolean }

const runOf = (c: Job): string => (c.run ? `#${c.run}` : '')

const withStatus = (checks: readonly Job[], status: string): string[] => checks.filter(c => c.status === status).map(c => c.name)

export const blockingOf = (checks: readonly Job[]): Job[] => checks.filter(c => !c.allow_failure)

export const runsOf = (blocking: readonly Job[]): string =>
  createHash('sha1')
    .update(
      blocking
        .map(c => `${show(c.id)}${runOf(c)}=${c.status}`)
        .sort()
        .join('\n'),
      'utf8',
    )
    .digest('hex')
    .slice(0, 12)

export function reportChecks({ sha, checks, runs_open, isFresh }: Seen, state: State, stuckAfter: number, { emit, quiet }: Say, onStage: (name: string, progress: string) => void = () => {}): Result | null {
  const sh = sha.slice(0, 8)
  const groups = stages(checks)
  const line = progress(groups)
  const tail = line ? ` | ${line}` : ''
  const blocking = blockingOf(checks)
  for (const c of checks) {
    let tag: string | null = null
    if (c.status === 'failed') tag = 'failed'
    else if (c.status === 'manual' && !c.allow_failure) tag = 'manual'
    if (tag && once(state, `${sha}:${show(c.id)}${runOf(c)}:${c.status}`)) {
      const optional = c.allow_failure ? ' (allowed to fail)' : ''
      emit(tag, `${c.name}${optional} id=${show(c.id)} ${c.url}${tail}`)
    }
    if (c.status === 'pending' && c.waited >= stuckAfter && once(state, `${sha}:${show(c.id)}:stuck`)) {
      emit('stuck', `${c.name} has waited ${Math.trunc(c.waited)} min for a runner id=${show(c.id)} ${c.url}${tail}`)
    }
  }

  const isFinished = blocking.length > 0 && !blocking.some(c => UNFINISHED.has(c.status)) && !filled(runs_open)
  for (const g of groups) {
    if (g.done && once(state, `${sha}:stage:${g.name}`) && !(isFresh || isFinished)) {
      const say = g.status === Result.Canceled ? emit : quiet
      say('stage', `${g.name} ${g.status} for ${sh} | ${progress(groups, g.name)}`)
      onStage(`${g.name} ${g.status}`, progress(groups, g.name))
    }
  }
  if (!isFinished) return null
  const failed = withStatus(blocking, 'failed')
  const canceled = withStatus(blocking, 'canceled')
  const [result, names] = failed.length ? [Result.Failed, failed] : canceled.length ? [Result.Canceled, canceled] : [Result.Passed, []]
  if (once(state, `${sha}:pipeline:${result}:${blocking.length}:${runsOf(blocking)}`)) {
    const detail = names.length ? `: ${names.join(', ')}` : ''
    emit('pipeline', `${result} for ${sh}${duration(blocking)}, ${names.length} of ${blocking.length} checks ${names.length ? result : 'failed'}${detail}${tail}`)
  }
  return result
}
