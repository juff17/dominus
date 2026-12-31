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
import { RouteScope } from '../../server/auth.ts'
import type { Context } from '../../server/context.ts'
import { bool, conflict, invalid, none, notFound, objectBody, route } from '../../server/http.ts'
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
    isWatcher(a) || closeQuestion(a, '', true).refuse !== undefined ? null : (picks.of(a.id) ?? closesByRule(settings().automations, forgesOf(a)))
}

export function closePickRoutes(ctx: Context, picks: ClosePicks, closesWhenMerged: ClosesWhenMerged): Part {
  const routes = [
    route('PUT', '/v1/agents/{agentId}/close-when-merged', RouteScope.Act, async req => {
      const a = ctx.agent(req.params.agentId)
      if (!a) throw notFound(t('desktop.api.agentGone'))
      const isOn = bool(objectBody(await req.body()), 'isOn')
      if (isOn === undefined) throw invalid('isOn', 'isOn must be true or false')
      if (closesWhenMerged(a) === null) throw conflict('cannot-close', t('desktop.api.cannotClose'))
      picks.pick(a.id, isOn)
      ctx.log.info('close when merged picked', { id: a.id, isOn })
      ctx.publish()
      return none()
    }),
  ]
  return { routes }
}
