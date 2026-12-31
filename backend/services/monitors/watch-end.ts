import { ForgeId, quote } from '../../core/forge.ts'
import type { ForgeCall } from '../../clients/forge/call.ts'
import { type JsonRecord, rec, records, str } from '../../core/json.ts'
import type { HostResult } from '../../clients/forge/prs.ts'
import { isMissing } from '../../clients/forge/pipe-jobs.ts'
import { JobState, type PipeTarget, githubJobState, gitlabJobState, parsePipeTarget } from '../../clients/forge/pipelines.ts'
import { prBase } from '../watchers/babysit.ts'
import { lockHeld } from '../../agents/watching/shared.ts'
import { sameUrl } from '../../core/pr-label.ts'
import { PrState, stateOf, statePath } from '../../clients/forge/pr-state.ts'
import { parsePrUrl } from '../../core/pr-url.ts'

export const WatchEnd = { Fine: 'fine', Failed: 'failed' } as const
export type WatchEnd = (typeof WatchEnd)[keyof typeof WatchEnd]

type EndWorld = {
  hosts: () => readonly HostResult[]
  call: ForgeCall
}

export function isPrWatched(target: string): boolean {
  const pr = parsePrUrl(target)
  return pr !== null && lockHeld(`${prBase({ host: pr.host, project: pr.repo }, pr.number)}.lock`)
}

const OVER: Partial<Record<JobState, WatchEnd>> = {
  [JobState.Success]: WatchEnd.Fine,
  [JobState.Skipped]: WatchEnd.Fine,
  [JobState.Canceled]: WatchEnd.Fine,
  [JobState.Failed]: WatchEnd.Failed,
}

const MOST_RUNS = 20
const isSha = (ref: string): boolean => /^[0-9a-f]{40}$/.test(ref)

function runPath(forge: ForgeId, t: PipeTarget): string {
  const ref = encodeURIComponent(t.ref)
  if (forge === ForgeId.Gl) return `projects/${quote(t.project)}/pipelines${t.id ? `/${t.id}` : `?${isSha(t.ref) ? 'sha' : 'ref'}=${ref}&per_page=${MOST_RUNS}`}`
  return `repos/${t.project}/actions/runs${t.id ? `/${t.id}` : `?${isSha(t.ref) ? 'head_sha' : 'branch'}=${ref}&per_page=${MOST_RUNS}`}`
}

const isFork = (run: JsonRecord): boolean => {
  const from = str(rec(run.head_repository).full_name)
  return from !== '' && from !== str(rec(run.repository).full_name)
}

async function pipelineEnd(w: EndWorld, t: PipeTarget): Promise<WatchEnd | null> {
  const forge = t.forge || w.hosts().find(h => h.host.toLowerCase() === t.host)?.forge
  if (!forge || !t.host) return WatchEnd.Failed
  const answer = await w.call(forge, t.host, runPath(forge, t))
  const isGitlab = forge === ForgeId.Gl
  const listed = t.id ? [rec(answer)] : records(isGitlab ? answer : rec(answer).workflow_runs).filter(r => !isFork(r))
  const ends = listed.map(r => ({ sha: str(isGitlab ? r.sha : r.head_sha), end: OVER[isGitlab ? gitlabJobState(str(r.status)) : githubJobState(str(r.status), str(r.conclusion))] }))
  if (ends.some(r => !r.end)) return null
  const newest = ends.filter(r => r.sha === ends[0]?.sha)
  return newest.length > 0 && newest.every(r => r.end === WatchEnd.Fine) ? WatchEnd.Fine : WatchEnd.Failed
}

export const targetEnd =
  (w: EndWorld) =>
  async (target: string): Promise<WatchEnd | null> => {
    const pr = parsePrUrl(target)
    if (pr && w.hosts().some(h => h.prs.some(p => sameUrl(p.url) === sameUrl(target)))) return null
    const pipe = pr ? null : parsePipeTarget(target)
    try {
      if (pr) return stateOf(pr.forge, await w.call(pr.forge, pr.host, statePath(pr))) === PrState.Open ? null : WatchEnd.Fine
      return pipe && (await pipelineEnd(w, pipe))
    } catch (err) {
      if (isMissing(err)) return WatchEnd.Failed
      throw err
    }
  }
