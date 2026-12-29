import { ForgeId, quote } from '../../core/forge.ts'
import { rec, records, str } from '../../core/json.ts'
import type { HostResult } from './forge.ts'
import { isMissing } from './jobs.ts'
import { PrState, stateOf, statePath } from './merges.ts'
import { JobState, type PipeTarget, githubJobState, gitlabJobState, parsePipeTarget } from './pipelines.ts'
import { parsePrUrl, sameUrl } from './rows.ts'

export const WatchEnd = { Fine: 'fine', Failed: 'failed' } as const
export type WatchEnd = (typeof WatchEnd)[keyof typeof WatchEnd]

type EndWorld = {
  hosts: () => readonly HostResult[]
  call: (forge: ForgeId, host: string, path: string) => Promise<unknown>
}

const OVER: Partial<Record<JobState, WatchEnd>> = {
  [JobState.Success]: WatchEnd.Fine,
  [JobState.Skipped]: WatchEnd.Fine,
  [JobState.Canceled]: WatchEnd.Fine,
  [JobState.Failed]: WatchEnd.Failed,
}

function runPath(forge: ForgeId, t: PipeTarget): string {
  const ref = encodeURIComponent(t.ref)
  if (forge === ForgeId.Gl) return `projects/${quote(t.project)}/pipelines${t.id ? `/${t.id}` : `?ref=${ref}&per_page=1`}`
  return `repos/${t.project}/actions/runs${t.id ? `/${t.id}` : `?branch=${ref}&per_page=1`}`
}

async function pipelineEnd(w: EndWorld, t: PipeTarget): Promise<WatchEnd | null> {
  const forge = t.forge || w.hosts().find(h => h.host.toLowerCase() === t.host)?.forge
  if (!forge || !t.host) return null
  const answer = await w.call(forge, t.host, runPath(forge, t))
  const isGitlab = forge === ForgeId.Gl
  const run = t.id ? rec(answer) : records(isGitlab ? answer : rec(answer).workflow_runs)[0]
  if (!run) return null
  return OVER[isGitlab ? gitlabJobState(str(run.status)) : githubJobState(str(run.status), str(run.conclusion))] ?? null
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
