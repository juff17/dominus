import type { ProposalJob } from '../../agents/proposals.ts'
import { ForgeId } from '../../core/forge.ts'
import type { Pipe } from '../../clients/forge/pipelines.ts'

export type Named = { id: string; name: string }

export const isOfRun = (runId: string, pipe: Pick<Pipe, 'forge' | 'id'>): boolean => pipe.forge === ForgeId.Gh && runId === String(pipe.id)

export function isRetryOf(retry: ProposalJob | undefined, pipe: Pick<Pipe, 'forge' | 'id'>, jobs: readonly Named[], job: Named): boolean {
  const id = String(retry?.id ?? '')
  if (jobs.some(j => j.id === id)) return job.id === id
  return isOfRun(String(retry?.run_id ?? ''), pipe) && job.name === retry?.name && jobs.filter(j => j.name === job.name).length === 1
}
