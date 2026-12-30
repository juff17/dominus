import { logger } from '../../core/log.ts'
import { APPROVAL_HISTORY, type ApprovalHistory, approvalHistory } from '../approval-history.ts'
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

let past: ApprovalHistory | null = null
export const postedOn: PostedOn = url => (past ??= approvalHistory({ file: APPROVAL_HISTORY, log: logger('approvals') })).postedOn(url)

let treeUsers: TreeUsers = () => null
export const treeUsersFrom = (of: TreeUsers): void => {
  treeUsers = of
}

const KINDS: readonly Kind[] = [...BABYSIT_KINDS, follow, job, open, comment, general, ...retractKinds(postedOn), jira, notice, worktreeKind(path => treeUsers(path))]

const kindNamed = (name: string): Kind | undefined => KINDS.find(k => k.kinds.includes(name))

let shared: Engine | null = null
export const sharedEngine = (): Engine => (shared ??= engine(realWorld(kindNamed)))
