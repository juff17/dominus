import { file } from '../../core/contract.ts'
import { logger } from '../../core/log.ts'
import { type ApprovalHistory, OLD_HISTORY, approvalHistory } from './history.ts'
import { type Engine, type World, engine, realWorld } from './engine.ts'
import { BABYSIT_KINDS } from './babysit.ts'
import { follow } from './follow.ts'
import { job } from './job.ts'
import { jira } from './jira.ts'
import { notice } from './notice.ts'
import { open } from './open.ts'
import { type PostedOn, retractKinds } from './retract.ts'
import { comment, general } from './review.ts'
import type { SettledApproval } from './tries.ts'
import type { Kind, Stored } from './types.ts'
import { type TreeUsers, worktreeKind } from './worktree.ts'

type EngineWorld = { postedOn: PostedOn; treeUsers: TreeUsers; refresh?: () => void; tryOf?: World['tryOf'] }

export function openEngine({ postedOn, treeUsers, refresh, tryOf }: EngineWorld): Engine {
  const kinds: readonly Kind[] = [...BABYSIT_KINDS, follow, job, open, comment, general, ...retractKinds(postedOn), jira, notice, worktreeKind(treeUsers)]
  return engine({ ...realWorld(name => kinds.find(k => k.kinds.includes(name))), ...(tryOf ? { tryOf } : {}), ...(refresh ? { refresh } : {}) })
}

export const openHistory = (tryOf: (p: Stored) => SettledApproval | null): ApprovalHistory => approvalHistory({ dir: file('approvals'), old: OLD_HISTORY, log: logger('approvals'), tryOf })
