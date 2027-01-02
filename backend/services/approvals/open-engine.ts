import type { Agent } from '../../agents/classify.ts'
import { By, type Stored } from './types.ts'
import { openEngine, openHistory } from './kinds.ts'
import type { Engine } from './engine.ts'
import type { Context } from '../../server/context.ts'
import { openedPr, retriedJob, settledHandoff } from './told.ts'
import type { ApprovalHistory } from './history.ts'
import { settledOf } from './tries.ts'
import type { PrsOf } from '../../clients/forge/agent-prs.ts'
import { summary } from './summary.ts'

export type Approvals = { engine: Engine; history: ApprovalHistory }

export type ApprovalNeeds = { prsOf: PrsOf; refresh: () => void; usersOf: (path: string) => readonly Agent[] | null }

const approverOf = (p: Stored): By => ((p.result as { auto?: unknown } | undefined)?.auto === true ? By.Auto : p.approved_by === 'agent' ? By.Agent : By.User)

export function openApprovals(ctx: Context, { prsOf, refresh, usersOf }: ApprovalNeeds): Approvals {
  const tryOf = (p: Stored, by: By) => settledOf(p, by, x => summary(x, ctx.agents(), prsOf))
  const history = openHistory(p => tryOf(p, approverOf(p)))
  const engine = openEngine({ postedOn: history.postedOn, treeUsers: usersOf, refresh, tryOf })
  engine.onSettled(p => {
    ctx.tell('approval settled', { id: p.id, kind: p.kind, handoff: settledHandoff(p), retriedJob: retriedJob(p) })
    const opened = openedPr(p)
    if (opened) ctx.tell('pr opened', opened)
  })
  return { engine, history }
}
