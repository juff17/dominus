import { createHash } from 'node:crypto'
import type { Agent } from '../agents/classify.ts'
import type { AgentdState } from '../agents/tick.ts'
import type { Logger } from '../core/log.ts'
import type { Result, Tone } from '../core/result.ts'
import type { Reply, Stream } from './http.ts'
import type { Tell } from './module.ts'
import type { Topic } from './topics.ts'

export type ActionResult = { isOk: boolean; message: string; tone?: Tone; name?: string; jobId?: string; isHeld?: boolean }

export type Context = {
  log: Logger
  state: () => AgentdState | null
  agents: () => Agent[]
  agent: (id: string) => Agent | undefined
  publish: () => void
  hold: (s: Stream) => () => void
  act: (asked: { isWaiting: boolean }, name: string, fields: Record<string, unknown>, work: () => Promise<ActionResult>) => Promise<Reply>
  tell: Tell
  changed: (topic: Topic, id?: string) => void
  sendsChanges: () => boolean
  outdated: (topic: Topic, id: string) => void
}

export const actionBody = (r: Result): ActionResult => ({ isOk: r.isOk, tone: r.tone, message: r.message })

export function agentsPart(ctx: Pick<Context, 'state'>, pick: (a: Agent) => unknown): () => string {
  let was: AgentdState | null | undefined
  let key = ''
  return () => {
    const st = ctx.state()
    if (st === was) return key
    was = st
    key = createHash('sha1').update(JSON.stringify((st?.agents ?? []).map(pick))).digest('hex').slice(0, 16)
    return key
  }
}
