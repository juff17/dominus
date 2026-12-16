import { statSync } from 'node:fs'
import { run } from '../core/proc.ts'
import { type ForgeId, jsonCall } from '../core/forge.ts'
import { t } from '../core/text.ts'
import { fileVersion } from '../core/versions.ts'
import { APPS, type Event, EVENTS, type ForgeApp, type Person, type Rule, appName, appOf, eventOf, eventView, personOf, placeOf, putEvent, ruleOf } from '../settings/automations.ts'
import { load, set, settingsFile } from '../settings/settings.ts'
import { forgeCall } from '../services/monitors/autowatch.ts'
import { configuredHosts } from '../services/monitors/cache.ts'
import type { HostResult } from '../services/monitors/forge.ts'
import { type Looked, type PeopleWorld, lookUp, seenPeople, unknownNames } from '../services/people.ts'
import type { Board } from '../services/tickets/tracker.ts'
import type { Context } from './context.ts'
import { type Route, conflict, invalid, notFound, objectBody, ok, oneOf, route, str } from './http.ts'

export type Sources = {
  hosts: () => readonly HostResult[]
  clones: () => ReadonlyMap<string, string>
  board: () => Board | null
  call?: PeopleWorld['call']
}

const LOOK_MS = 15_000
const FORGE_APPS: readonly ForgeApp[] = ['github', 'gitlab']
const isForge = (app: string): app is ForgeApp => app === 'github' || app === 'gitlab'

function reposOf(app: ForgeApp, src: Sources): string[] {
  const here = configuredHosts(load()).filter(h => appOf(h.forge) === app)
  const own = src.hosts().filter(h => appOf(h.forge) === app).flatMap(h => h.prs.map(pr => `${h.host}/${pr.repo}`))
  const cloned = [...src.clones().keys()].filter(k => here.some(h => k.startsWith(`${h.host.replace(/:\d+$/, '').toLowerCase()}/`)))
  const out = new Map<string, string>()
  for (const r of [...own, ...cloned].map(x => x.replace(/^([^/:]+):\d+\//, '$1/'))) if (!out.has(r.toLowerCase())) out.set(r.toLowerCase(), r)
  return [...out.values()].sort((a, b) => a.localeCompare(b))
}

export function automationsView(src: Sources) {
  const v = load()
  const board = src.board()
  const hosts = configuredHosts(v)
  const seen = seenPeople(src.hosts())
  const people = [...v['automations.people'], ...seen.filter(s => !v['automations.people'].some(p => p.app === s.app && p.name.toLowerCase() === s.name.toLowerCase()))]
  return {
    apps: APPS.map(app => ({
      id: app,
      name: appName(app),
      where: isForge(app) ? hosts.filter(h => appOf(h.forge) === app).map(h => h.host) : app === 'jira' && v['jira.boardName'] ? [v['jira.boardName']] : [],
      events: EVENTS.filter(e => e.app === app).map(eventView),
    })),
    rules: v.automations,
    savedAt: statSync(settingsFile(), { throwIfNoEntry: false })?.mtimeMs ?? 0,
    board: board ? { id: board.id, name: board.name, columns: board.columns.map(c => ({ id: c.id, name: c.name })) } : null,
    people: Object.fromEntries(FORGE_APPS.map(app => [app, people.filter(p => p.app === app).map(({ name, isBot }) => ({ name, isBot }))])),
    repos: Object.fromEntries(FORGE_APPS.map(app => [app, reposOf(app, src)])),
  }
}

function checkColumns(mine: readonly Rule[], had: readonly Rule[], board: Board | null): string {
  if (!board) throw conflict('no-board', t('automations.notes.noBoard'))
  for (const r of mine) {
    const isKept = had.some(x => x.id === r.id && x.which === r.which)
    if (r.board !== board.id || (!isKept && !board.columns.some(c => c.id === r.which))) throw invalid('rules', t('automations.notes.noColumn'))
  }
  return board.id
}

function saved(e: Event, given: unknown, src: Sources): Rule[] {
  const bad = () => invalid('rules', t('automations.notes.badRules', { place: placeOf({ app: e.app, event: e.id }) }))
  if (!Array.isArray(given)) throw bad()
  const mine = given.map(ruleOf)
  if (!mine.every((r): r is Rule => r !== null && r.app === e.app && r.event === e.id)) throw bad()
  const v = load()
  const had = v.automations
  if (isForge(e.app)) {
    const app = e.app
    const kept = had.map(r => ({ app, name: r.app === app ? personOf(r.which) : '', isBot: false }))
    const [name] = unknownNames(app, mine, [...v['automations.people'], ...seenPeople(src.hosts()), ...kept])
    if (name) throw invalid('rules', t('automations.notes.unknownPerson', { name, app: appName(app) }))
  }
  const board = e.pick === 'columns' ? checkColumns(mine, had, src.board()) : undefined
  const next = putEvent(had, e, mine, board)
  const isWhole = mine.every(r => next.some(x => x.id === r.id))
  if (!isWhole) throw bad()
  return next
}

function answer(app: ForgeApp, typed: string, r: Looked) {
  const words = { app: appName(app), name: typed.trim().replace(/^@/, '') }
  if (r.status === 'found') return { status: r.status, name: r.person.name, isBot: r.person.isBot, message: t('automations.notes.found', { ...words, name: r.person.name }) }
  if (r.status === 'missing') return { status: r.status, ...(r.bot ? { bot: r.bot } : {}), message: t(r.bot ? 'automations.notes.notFoundBot' : 'automations.notes.notFound', words) }
  return { status: r.status, message: t(`automations.notes.${{ off: 'noHost', invalid: 'badName', unchecked: 'notChecked' }[r.status]}`, words) }
}

export function automationRoutes(ctx: Context, src: Sources): Route[] {
  const call = src.call ?? ((forge: ForgeId, host: string, path: string) => forgeCall(jsonCall(run, LOOK_MS))(forge, host, path))
  const people: PeopleWorld = {
    hosts: () => configuredHosts(load()),
    seen: src.hosts,
    saved: () => load()['automations.people'],
    save: (list: readonly Person[]) => void set('automations.people', list),
    call,
    log: ctx.log,
  }
  ctx.resource('/v1/automations', () => [
    fileVersion(settingsFile()),
    src.board()?.id,
    src.board()?.columns.map(c => [c.id, c.name]),
    seenPeople(src.hosts()).map(p => [p.app, p.name]),
    FORGE_APPS.map(app => reposOf(app, src)),
  ])
  return [
    route('GET', '/v1/automations', 'read', () => ok(automationsView(src))),

    route('PUT', '/v1/automations/{app}/{event}', 'admin', async req => {
      const { app, event } = req.params
      const e = eventOf(app, event)
      if (!e) throw notFound(t('automations.notes.noEvent', { id: `${app}/${event}` }))
      const next = saved(e, objectBody(await req.body()).rules, src)
      set('automations', next)
      const mine = next.filter(r => r.app === e.app && r.event === e.id)
      ctx.log.info('rules changed', { app, event, n: mine.length, on: mine.filter(r => r.isOn).length })
      ctx.publish()
      return ok(automationsView(src))
    }),

    route('POST', '/v1/automations/people', 'admin', async req => {
      const o = objectBody(await req.body())
      const app = oneOf(o, 'app', FORGE_APPS, true) as ForgeApp
      const name = str(o, 'name', { required: true }) ?? ''
      const r = await lookUp(people, app, name)
      if (r.status === 'found') ctx.publish()
      return ok(answer(app, name, r))
    }),
  ]
}
