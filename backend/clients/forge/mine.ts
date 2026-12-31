import { count } from '../../core/coerce.ts'
import { ForgeId } from '../../core/forge.ts'
import { type JsonRecord, num, rec, records, str } from '../../core/json.ts'

const GL_NOT_YOURS = new Set(['schedule', 'parent_pipeline'])
const GH_NOT_YOURS = new Set(['schedule'])
const MR_REF = /^refs\/merge-requests\/(\d+)\//

const isSame = (a: string, b: string): boolean => a.toLowerCase() === b.toLowerCase()

export function gitlabStarted(list: unknown, me: string): JsonRecord[] {
  return records(list).filter(p => {
    const who = str(rec(p.user).username)
    return !GL_NOT_YOURS.has(str(p.source)) && (!who || isSame(who, me))
  })
}

export function githubStarted(answer: unknown, me: string): JsonRecord[] {
  return records(rec(answer).workflow_runs).filter(r => !GH_NOT_YOURS.has(str(r.event)) && isSame(str(rec(r.triggering_actor).login) || str(rec(r.actor).login), me))
}

export const gitlabPrNumber = (pipeline: JsonRecord): number => count(MR_REF.exec(str(pipeline.ref))?.[1] ?? '')
export const githubPrNumber = (run: JsonRecord): number => num(records(run.pull_requests)[0]?.number)

export function minePath(forge: ForgeId, project: string, me: string, since: number, per = 20): string {
  const iso = new Date(since).toISOString()
  if (forge === ForgeId.Gl) return `projects/${encodeURIComponent(project)}/pipelines?username=${encodeURIComponent(me)}&updated_after=${encodeURIComponent(iso)}&per_page=${per}`
  return `repos/${project}/actions/runs?actor=${encodeURIComponent(me)}&created=${encodeURIComponent(`>=${iso.slice(0, 19)}Z`)}&per_page=${per}`
}
