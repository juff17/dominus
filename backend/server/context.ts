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
  isEnding: () => boolean
  publish: () => void
  hold: (s: Stream) => () => void
  act: (asked: { isWaiting: boolean }, name: string, fields: Record<string, unknown>, work: () => Promise<ActionResult>) => Promise<Reply>
  tell: Tell
  changed: (topic: Topic, id?: string) => void
  sendsChanges: () => boolean
  outdated: (topic: Topic, id: string) => void
}

export const actionBody = (r: Result): ActionResult => ({ isOk: r.isOk, tone: r.tone, message: r.message })
