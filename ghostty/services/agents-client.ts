// The agent services (agents.ts) through dominusd's API, for the hub: the
// same answers, closes, restarts, monitor stops and starts, run by dominusd.
// The checks are pure and run here on the agents dominusd last sent, so the
// hub's questions need no round trip; each act asks dominusd, which checks
// again.

import type { Agent } from '../agents/classify.ts'
import { type LaunchSpec, launch } from '../agents/launch.ts'
import type { Logger } from '../core/log.ts'
import { t } from '../core/text.ts'
import { type AgentServices, type Monitored, answerRefused, closeHolds, restartAllCheck, stopMonitorCheck } from './agents.ts'
import { type Caller, request } from './remote.ts'
import { type Result, bad, info } from './result.ts'

const path = (id: string, verb: string) => `/v1/agents/${encodeURIComponent(id)}/${verb}`

// Marks it seen, so a done agent leaves the board.
export const seenOverApi = (c: Caller, id: string): Promise<Result> => request(c, 'POST', path(id, 'seen'))

// A refusal dominusd answered with (409) reads as the check's own would.
const refusal = (r: Result, code: string): Result => (r.code === code ? info(r.message, code) : r)

// The task New agent's form chose, as POST /v1/agents takes it.
function startBody(spec: LaunchSpec & { kind: 'task' }): Record<string, unknown> {
  const body: Record<string, unknown> = { folder: spec.cwd, prompt: spec.prompt ?? '' }
  if (spec.name) body.name = spec.name
  if (spec.model) body.model = spec.model
  if (spec.mode) body.permissionMode = spec.mode
  if (spec.effort) body.effort = spec.effort
  if (spec.chrome !== undefined) body.hasChrome = spec.chrome
  if (spec.sandbox !== undefined) body.isSandboxed = spec.sandbox
  if (spec.worktree !== undefined) body.inWorktree = spec.worktree
  if (spec.images?.length) body.images = spec.images
  return body
}

// `openKey` is the key that opens a session, named when a prompt can be
// answered only from inside it.
export type ClientOptions = { openKey?: string; log?: Pick<Logger, 'info'> }

export function agentsOverApi(c: Caller, agents: () => Agent[], { openKey = '', log }: ClientOptions = {}): AgentServices {
  return {
    async answer(a, allow) {
      const refused = answerRefused(a, openKey)
      if (refused) return refused
      // The prompt as the hub shows it: one that replaced it is left alone.
      return refusal(await request(c, 'POST', path(a.id, 'answer'), { decision: allow ? 'allow' : 'deny', cmd: a.cmd, since: a.since }), 'not-waiting')
    },
    async close(a, place, before) {
      const q = closeHolds(a, agents().find(x => x.id === a.id), place)
      if ('refuse' in q) {
        log?.info('agent closed', { id: a.id, ok: false, reason: q.reason })
        return info(q.refuse, 'cannot-close')
      }
      await before?.()
      return refusal(await request(c, 'POST', path(a.id, 'close'), { place, how: q.how }), 'cannot-close')
    },
    async restart(a) {
      if (!a.stopped || !a.jobId) return info(t('hub.notes.notStopped', { title: a.title }), 'not-stopped')
      return refusal(await request(c, 'POST', `${path(a.id, 'restart')}?wait=true`), 'not-stopped')
    },
    restartAllCheck: () => restartAllCheck(agents()),
    restartAll: ids => request(c, 'POST', '/v1/agents/restart-stopped?wait=true', { agentIds: ids }),
    stopMonitorCheck: (m: Monitored) => stopMonitorCheck(m),
    stopMonitor: m => request(c, 'POST', `/v1/monitors/${encodeURIComponent(m.key)}/stop`),
    async start(spec) {
      const data = { name: launch(spec).name }
      // Monitors start from Alt+M, which asks dominusd itself.
      if (spec.kind !== 'task') return { ...bad(`${spec.kind} isn't started here`), data }
      return { ...(await request(c, 'POST', '/v1/agents?wait=true', startBody(spec))), data }
    },
    // request() logs a refusal; the hub's own marks say it in the footer.
    seen: a => void seenOverApi(c, a.id),
  }
}
