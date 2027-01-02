import { agentClients } from '../../agents/clients.ts'
import { movedSince, nudge } from '../../agents/nudge.ts'
import type { Context } from '../../server/context.ts'
import type { Module } from '../../server/module.ts'
import { handBackTeller } from './hand-backs.ts'
import { watched } from './watched.ts'

const TELL_TICK_MS = 5000

export function openHandBacks(ctx: Context): Partial<Module> {
  const clients = agentClients(ctx.log)
  const run = handBackTeller({
    kept: watched(),
    agents: () => (ctx.state() ? ctx.agents() : null),
    tell: (a, prompt) => nudge({ ...clients, isMoving: movedSince(ctx.agents, Date.now()) }, a, prompt),
    now: Date.now,
    log: ctx.log,
  })
  return { jobs: [{ name: 'tell hand-backs', everyMs: TELL_TICK_MS, run }] }
}
