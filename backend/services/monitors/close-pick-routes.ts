import { join } from 'node:path'
import { isWatcher } from '../../agents/board.ts'
import type { Agent } from '../../agents/classify.ts'
import type { ForgeId } from '../../core/forge.ts'
import { t } from '../../core/text.ts'
import { closeQuestion } from '../../agents/control.ts'
import { type ClosePicks, closePicks, closesByRule } from './close-picks.ts'
import { checkoutRemotes } from '../../clients/forge/agent-prs.ts'
import { monitorsDir } from './attach.ts'
import { repoKey } from '../../clients/forge/checkout.ts'
import type { HostResult } from '../../clients/forge/prs.ts'
import { load as settings } from '../../settings/settings.ts'
import type { Context } from '../../server/context.ts'
import { conflict, none, notFound } from '../../server/http.ts'
import { serving } from '../../server/serve.ts'
import { MONITOR_API } from './api.ts'
import type { Part } from '../../server/module.ts'

export const openClosePicks = (ctx: Context): ClosePicks => closePicks({ file: join(monitorsDir(), 'close-picks.json'), log: ctx.log, now: Date.now })

export type ClosesWhenMerged = (a: Agent) => boolean | null

export function closesWhenMergedOf(picks: ClosePicks, hosts: () => readonly HostResult[]): ClosesWhenMerged {
  const remotes = checkoutRemotes()
  const forgesOf = (a: Agent): ForgeId[] => {
    const keys = a.cwd ? [...remotes(a.cwd)] : []
    return hosts().flatMap(h => (keys.some(k => k.startsWith(repoKey(h.host, ''))) ? [h.forge] : []))
  }
  return a =>
    isWatcher(a) || closeQuestion(a, '', true).refuse !== undefined ? null : (picks.of(a.id, a.formerIds) ?? closesByRule(settings().automations, forgesOf(a)))
}

export function closePickRoutes(ctx: Context, picks: ClosePicks, closesWhenMerged: ClosesWhenMerged): Part {
  const routes = [
    serving(MONITOR_API)('PUT /v1/agents/{agentId}/close-when-merged', ({ params, body: { isOn } }) => {
      const a = ctx.agent(params.agentId)
      if (!a) throw notFound(t('desktop.api.agentGone'))
      if (closesWhenMerged(a) === null) throw conflict('cannot-close', t('desktop.api.cannotClose'))
      picks.pick(a.id, isOn)
      ctx.log.info('close when merged picked', { id: a.id, isOn })
      ctx.publish()
      return none()
    }),
  ]
  return { routes }
}
