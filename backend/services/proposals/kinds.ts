// Every kind dominusd makes and settles itself, and the one engine that
// runs them in this process: its lock is what keeps two approvals of one
// proposal apart, so the routes and the tray's buttons share it.

import { type Engine, engine, realWorld } from './engine.ts'
import { BABYSIT_KINDS } from './babysit.ts'
import { jira } from './jira.ts'
import { notice } from './notice.ts'
import { open } from './open.ts'
import { comment, general } from './review.ts'
import type { Kind } from './types.ts'

export const KINDS: readonly Kind[] = [...BABYSIT_KINDS, open, comment, general, jira, notice]

export const kindNamed = (name: string): Kind | undefined => KINDS.find(k => k.kinds.includes(name))

let shared: Engine | null = null
export const sharedEngine = (): Engine => (shared ??= engine(realWorld(kindNamed)))
