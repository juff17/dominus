import { type Engine, engine, realWorld } from './engine.ts'
import { BABYSIT_KINDS } from './babysit.ts'
import { follow } from './follow.ts'
import { job } from './job.ts'
import { jira } from './jira.ts'
import { notice } from './notice.ts'
import { open } from './open.ts'
import { comment, general } from './review.ts'
import type { Kind } from './types.ts'
import { worktree } from './worktree.ts'

export const KINDS: readonly Kind[] = [...BABYSIT_KINDS, follow, job, open, comment, general, jira, notice, worktree]

export const kindNamed = (name: string): Kind | undefined => KINDS.find(k => k.kinds.includes(name))

let shared: Engine | null = null
export const sharedEngine = (): Engine => (shared ??= engine(realWorld(kindNamed)))
