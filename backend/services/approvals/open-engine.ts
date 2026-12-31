import type { Agent } from '../../agents/classify.ts'
import type { Stored } from './types.ts'
import { openEngine, openHistory } from './kinds.ts'
import { By, type Engine, fileStore } from './engine.ts'
import type { Context } from '../../server/context.ts'
import { openedPr, settledHandoff } from './told.ts'
import { type ApprovalHistory, settledOf } from './history.ts'
import type { PrsOf } from '../../clients/forge/agent-prs.ts'
import { summary } from './summary.ts'

export type Approvals = { engine: Engine; history: ApprovalHistory }

export type ApprovalNeeds = { prsOf: PrsOf; refresh: () => void; usersOf: (path: string) => readonly Agent[] | null }

export function openApprovals(ctx: Context, { prsOf, refresh, usersOf }: ApprovalNeeds): Approvals {
  const history = openHistory()
  const engine = openEngine({ postedOn: history.postedOn, treeUsers: usersOf, refresh })
  engine.onSettled(p => {
    ctx.tell('approval settled', { id: p.id, kind: p.kind, handoff: settledHandoff(p) })
    const opened = openedPr(p)
    if (opened) ctx.tell('pr opened', opened)
  })
  keepHistory(ctx, history, engine, prsOf)
  return { engine, history }
}

const approverOf = (p: Stored): By => ((p.result as { auto?: unknown } | undefined)?.auto === true ? By.Auto : p.approved_by === 'agent' ? By.Agent : By.User)

function keepHistory(ctx: Context, past: ApprovalHistory, engine: Pick<Engine, 'onSettled'>, prsOf: PrsOf): void {
  const settled = (p: Stored, by: By) => settledOf(p, by, x => summary(x, ctx.agents(), prsOf))
  if (past.isNew()) {
    const found = fileStore()
      .every()
      .flatMap(p => settled(p, approverOf(p)) ?? [])
    try {
      past.add(found)
      ctx.log.info('approval history started', { n: found.length })
    } catch (err) {
      ctx.log.warn('approval history not started', { err })
    }
  }
  engine.onSettled((p, _status, by) => {
    const entry = settled(p, by)
    if (entry) past.add([entry])
  })
}
