import { t } from '../../core/text.ts'
import { type ForgeApp, type Person, appName, eventOf } from '../../settings/automations.ts'
import { load, set } from '../../settings/settings.ts'
import { type Looked, type PeopleWorld, lookUp, seenPeople } from './people.ts'
import type { Context } from '../../server/context.ts'
import { notFound } from '../../server/http.ts'
import { serving } from '../../server/serve.ts'
import { AUTOMATION_API } from './api.ts'
import { configuredHosts } from '../../clients/forge/hosts.ts'
import { forgeCall } from '../../clients/forge/call.ts'
import { type Part, resource } from '../../server/module.ts'
import { FORGE_APPS, type Sources, automationsView, reposOf, savedRules } from './rules.ts'

const LOOK_MS = 15_000
const serve = serving(AUTOMATION_API)

function found(app: ForgeApp, typed: string, r: Looked) {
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
    resource('automations', () => [
      src.board()?.id,
      src.board()?.columns.map(c => [c.id, c.name]),
      seenPeople(src.hosts()).map(p => [p.app, p.name]),
      FORGE_APPS.map(app => reposOf(app, src)),
    ]),
  ]
  const routes = [
    serve('GET /v1/automations', ({ answer }) => answer(200, automationsView(seen))),

    serve('PUT /v1/automations/{app}/{event}', ({ params: { app, event }, body, answer }) => {
      const e = eventOf(app, event)
      if (!e) throw notFound(t('automations.notes.noEvent', { id: `${app}/${event}` }))
      const next = savedRules(e, body.rules, src)
      set('automations', next)
      const mine = next.filter(r => r.app === e.app && r.event === e.id)
      ctx.log.info('rules changed', { app, event, n: mine.length, on: mine.filter(r => r.isOn).length })
      ctx.publish()
      return answer(200, automationsView(seen))
    }),

    serve('POST /v1/automations/people', async ({ body: { app, name }, answer }) => {
      const r = await lookUp(people, app, name)
      if (r.status === 'found') ctx.publish()
      return answer(200, found(app, name, r))
    }),
  ]
  return { routes, resources }
}
