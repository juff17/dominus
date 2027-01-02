import { statSync } from 'node:fs'
import { errorMessage } from '../../core/log.ts'
import { t } from '../../core/text.ts'
import { APPS, App, type EnvChoice, type Event, ForgeApp, Picks, type Rule, appName, appOf, groupsOf, personOf, placeOf, putEvent, ruleOf } from '../../settings/automations.ts'
import { listEnvironments } from '../../settings/environments.ts'
import { load, settingsFile } from '../../settings/settings.ts'
import type { HostResult } from '../../clients/forge/prs.ts'
import { type PeopleWorld, seenPeople, unknownNames } from './people.ts'
import type { Board } from '../../clients/jira/tracker.ts'
import { isElsewhere, rulesHere } from '../../clients/jira/columns.ts'
import type { Context } from '../../server/context.ts'
import { conflict, invalid } from '../../server/http.ts'
import { configuredHosts } from '../../clients/forge/hosts.ts'

export type Sources = {
  hosts: () => readonly HostResult[]
  clones: () => ReadonlyMap<string, string>
  board: () => Board | null
  site: () => string
  call?: PeopleWorld['call']
  environments?: () => readonly EnvChoice[]
  log?: Pick<Context['log'], 'warn'>
}

export const FORGE_APPS: readonly ForgeApp[] = [ForgeApp.Github, ForgeApp.Gitlab]
const forEach = <T>(make: (app: ForgeApp) => T): Record<ForgeApp, T> => ({ github: make(ForgeApp.Github), gitlab: make(ForgeApp.Gitlab) })
const isForge = (app: string): app is ForgeApp => app === 'github' || app === 'gitlab'

export function reposOf(app: ForgeApp, src: Sources): string[] {
  const here = configuredHosts(load()).filter(h => appOf(h.forge) === app)
  const own = src.hosts().filter(h => appOf(h.forge) === app).flatMap(h => h.prs.map(pr => `${h.host}/${pr.repo}`))
  const cloned = [...src.clones().keys()].filter(k => here.some(h => k.startsWith(`${h.host.replace(/:\d+$/, '').toLowerCase()}/`)))
  const out = new Map<string, string>()
  for (const r of [...own, ...cloned].map(x => x.replace(/^([^/:]+):\d+\//, '$1/'))) if (!out.has(r.toLowerCase())) out.set(r.toLowerCase(), r)
  return [...out.values()].sort((a, b) => a.localeCompare(b))
}

function envChoices(src: Sources, rules: readonly Rule[]): EnvChoice[] {
  let saved: readonly EnvChoice[] = []
  try {
    saved = src.environments ? src.environments() : listEnvironments().environments
  } catch (err) {
    src.log?.warn('environments not listed', { err: errorMessage(err) })
  }
  const gone = [...new Set(rules.flatMap(r => (r.env && !saved.some(e => e.id === r.env) ? [r.env] : [])))]
  return [...saved.map(e => ({ id: e.id, name: e.name })), ...gone.map(id => ({ id, name: t('automations.fields.env.gone') }))]
}

export function automationsView(src: Sources) {
  const v = load()
  const envs = envChoices(src, v.automations)
  const board = src.board()
  const hosts = configuredHosts(v)
  const seen = seenPeople(src.hosts())
  const people = [...v['automations.people'], ...seen.filter(s => !v['automations.people'].some(p => p.app === s.app && p.name.toLowerCase() === s.name.toLowerCase()))]
  return {
    apps: APPS.map(app => ({
      id: app,
      name: appName(app),
      where: isForge(app) ? hosts.filter(h => appOf(h.forge) === app).map(h => h.host) : app === App.Jira && v['jira.boardName'] ? [v['jira.boardName']] : [],
      groups: groupsOf(app, envs),
    })),
    rules: rulesHere(v.automations, { board: board?.id ?? '', columns: board?.columns ?? [], site: src.site() }).map(({ site: _, ...r }) => r),
    savedAt: statSync(settingsFile(), { throwIfNoEntry: false })?.mtimeMs ?? 0,
    board: board ? { id: board.id, name: board.name, columns: board.columns.map(c => ({ id: c.id, name: c.name })) } : null,
    people: forEach(app => people.filter(p => p.app === app).map(({ name, isBot }) => ({ name, isBot }))),
    repos: forEach(app => reposOf(app, src)),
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

export function savedRules(e: Event, given: unknown, src: Sources): Rule[] {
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
  const board = e.pick === Picks.Columns ? checkColumns(mine, had, src.board()) : undefined
  const next = putEvent(had, e, mine, board, r => isElsewhere(r, src.site()))
  const isWhole = mine.every(r => next.some(x => x.id === r.id))
  if (!isWhole) throw bad()
  return next
}
