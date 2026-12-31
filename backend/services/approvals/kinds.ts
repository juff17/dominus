import { logger } from '../../core/log.ts'
import { APPROVAL_HISTORY, type ApprovalHistory, approvalHistory } from './history.ts'
import { type Engine, engine, realWorld } from './engine.ts'
import { BABYSIT_KINDS } from './babysit.ts'
import { follow } from './follow.ts'
import { job } from './job.ts'
import { jira } from './jira.ts'
import { notice } from './notice.ts'
import { open } from './open.ts'
import { type PostedOn, retractKinds } from './retract.ts'
import { comment, general } from './review.ts'
import type { Kind } from './types.ts'
import { type TreeUsers, worktreeKind } from './worktree.ts'

type EngineWorld = { postedOn: PostedOn; treeUsers: TreeUsers; refresh?: () => void }

export function openEngine({ postedOn, treeUsers, refresh }: EngineWorld): Engine {
  const kinds: readonly Kind[] = [...BABYSIT_KINDS, follow, job, open, comment, general, ...retractKinds(postedOn), jira, notice, worktreeKind(treeUsers)]
  return engine({ ...realWorld(name => kinds.find(k => k.kinds.includes(name))), ...(refresh ? { refresh } : {}) })
}

export const openHistory = (): ApprovalHistory => approvalHistory({ file: APPROVAL_HISTORY, log: logger('approvals') })
