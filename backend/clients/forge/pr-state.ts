import { ForgeId, quote } from '../../core/forge.ts'
import { rec, str } from '../../core/json.ts'

export type MergedPr = { forge: ForgeId; host: string; repo: string; number: number; url: string; head: string }

export const PrState = { Merged: 'merged', Closed: 'closed', Open: 'open' } as const
export type PrState = (typeof PrState)[keyof typeof PrState]
export type GonePr = { pr: MergedPr; state: Exclude<PrState, 'open'> }

export const statePath = (pr: Pick<MergedPr, 'forge' | 'repo' | 'number'>): string =>
  pr.forge === ForgeId.Gl ? `projects/${quote(pr.repo)}/merge_requests/${pr.number}` : `repos/${pr.repo}/pulls/${pr.number}`

export function stateOf(forge: ForgeId, answer: unknown): PrState {
  const a = rec(answer)
  if (forge === ForgeId.Gl) {
    const s = str(a.state)
    return s === 'merged' ? PrState.Merged : s === 'closed' ? PrState.Closed : PrState.Open
  }
  if (a.merged === true || str(a.merged_at)) return PrState.Merged
  return str(a.state) === 'closed' ? PrState.Closed : PrState.Open
}
