import { t } from '../../core/text.ts'
import { fileVersion } from '../../core/versions.ts'
import { type ForgeApp, type Person, appName, eventOf } from '../../settings/automations.ts'
import { environmentsFile } from '../../settings/environments.ts'
import { load, set, settingsFile } from '../../settings/settings.ts'
import { type Looked, type PeopleWorld, lookUp, seenPeople } from './people.ts'
import type { Context } from '../../server/context.ts'
import { notFound, objectBody, ok, oneOf, route, str } from '../../server/http.ts'
import { RouteScope } from '../../server/auth.ts'
import { configuredHosts } from '../../clients/forge/hosts.ts'
import { forgeCall } from '../../clients/forge/call.ts'
import { type Part, resource } from '../../server/module.ts'
import { FORGE_APPS, type Sources, automationsView, reposOf, savedRules } from './rules.ts'

const LOOK_MS = 15_000

function answer(app: ForgeApp, typed: string, r: Looked) {
  const words = { app: appName(app), name: typed.trim().replace(/^@/, '') }
  if (r.status === 'found') return { status: r.status, name: r.person.name, isBot: r.person.isBot, message: t('automations.notes.found', { ...words, name: r.person.name }) }
  if (r.status === 'missing') return { status: r.status, ...(r.bot ? { bot: r.bot } : {}), message: t(r.bot ? 'automations.notes.notFoundBot' : 'automations.notes.notFound', words) }
  return { status: r.status, message: t(`automations.notes.${{ off: 'noHost', invalid: 'badName', unchecked: 'notChecked' }[r.status]}`, words) }
}

export function automationRoutes(ctx: Context, src: Sources): Part {
  const seen: Sources = { log: ctx.log, ...src }
  const call = src.call ?? forgeCall(LOOK_MS)
  const people: PeopleWorld = {
    hosts: () => configuredHosts(load()),
    seen: src.hosts,
    saved: () => load()['automations.people'],
    save: (list: readonly Person[]) => void set('automations.people', list),
    call,
    log: ctx.log,
  }
  const resources = [
    resource('/v1/automations', () => [
      fileVersion(settingsFile()),
      fileVersion(environmentsFile()),
      src.board()?.id,
      src.board()?.columns.map(c => [c.id, c.name]),
      seenPeople(src.hosts()).map(p => [p.app, p.name]),
      FORGE_APPS.map(app => reposOf(app, src)),
    ]),
  ]
  const routes = [
    route('GET', '/v1/automations', RouteScope.Read, () => ok(automationsView(seen))),

    route('PUT', '/v1/automations/{app}/{event}', RouteScope.Admin, async req => {
      const { app, event } = req.params
      const e = eventOf(app, event)
      if (!e) throw notFound(t('automations.notes.noEvent', { id: `${app}/${event}` }))
      const next = savedRules(e, objectBody(await req.body()).rules, src)
      set('automations', next)
      const mine = next.filter(r => r.app === e.app && r.event === e.id)
      ctx.log.info('rules changed', { app, event, n: mine.length, on: mine.filter(r => r.isOn).length })
      ctx.publish()
      return ok(automationsView(seen))
    }),

    route('POST', '/v1/automations/people', RouteScope.Admin, async req => {
      const o = objectBody(await req.body())
      const app = oneOf(o, 'app', FORGE_APPS, true) as ForgeApp
      const name = str(o, 'name', { required: true }) ?? ''
      const r = await lookUp(people, app, name)
      if (r.status === 'found') ctx.publish()
      return ok(answer(app, name, r))
    }),
  ]
  return { routes, resources }
}
