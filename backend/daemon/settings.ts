import { t } from '../core/text.ts'
import { BY_KEY, SECTIONS, type SettingKey, type SettingRow } from '../settings/catalog.ts'
import { PROMPTS as PROMPT_IDS, type PromptFile, fileOf, resetPrompt, savePrompt, viewOf } from '../settings/prompts.ts'
import { problemWith } from '../settings/apps.ts'
import { terminalOf } from '../settings/terminal.ts'
import { load, parseHosts, parseList, reset, resetAll, setMany, settingsFile, valid } from '../settings/settings.ts'
import { fileVersion } from '../core/versions.ts'
import { type InstalledSkill, installedSkills } from '../core/skills.ts'
import { skillChoices } from '../settings/rows.ts'
import { autoStartPatch, loginsOf } from '../services/monitors/autostart.ts'
import type { HostResult } from '../services/monitors/forge.ts'
import type { Context } from './context.ts'
import { type Route, invalid, notFound, objectBody, ok, route, str } from './http.ts'

function rowView(r: object, values: Record<string, unknown>, skills: () => InstalledSkill[]) {
  const out: Record<string, unknown> = {}
  for (const [k, v] of Object.entries(r)) out[k] = v instanceof RegExp ? v.source : v
  if ('key' in r && typeof r.key === 'string') out.value = values[r.key]
  const s = BY_KEY.get(String(out.key))
  if (s?.type === 'skill') out.choices = skillChoices(s, String(out.value), skills())
  return out
}

export function settingsView(found: () => InstalledSkill[] = installedSkills) {
  const values = load() as unknown as Record<string, unknown>
  let listed: InstalledSkill[] | undefined
  const skills = () => (listed ??= found())
  return { sections: SECTIONS.map(s => ({ id: s.id, group: s.group, name: s.name, where: s.where, rows: s.rows.map(r => rowView(r, values, skills)) })) }
}

function cleaned(r: SettingRow | undefined, v: unknown): unknown {
  const text = typeof v === 'string' ? v : Array.isArray(v) && v.every(x => typeof x === 'string') ? v.join(',') : null
  if (!r || text === null) return v
  if (r.type === 'hosts') return parseHosts(text) ?? v
  if (r.type === 'list') return parseList(r, text) ?? v
  return v
}

function check(o: Record<string, unknown>): SettingRow[] {
  for (const [key, value] of Object.entries(o)) o[key] = cleaned(BY_KEY.get(key) as SettingRow | undefined, value)
  const rows = Object.entries(o).map(([key, value]) => {
    const r = BY_KEY.get(key) as SettingRow | undefined
    if (!r) throw invalid(key, t('desktop.api.noSetting', { key }))
    if (!valid(r, value)) throw invalid(key, t('desktop.api.badValue', { key }))
    const problem = r.type === 'file' && r.exec && value !== '' ? problemWith(value as string) : null
    if (problem) throw invalid(key, problem)
    return r
  })
  return rows
}

const PLAIN = new Set(['bool', 'choice', 'number'])
export const plainValues = (patch: Record<string, unknown>): Record<string, unknown> =>
  Object.fromEntries(Object.entries(patch).filter(([key]) => PLAIN.has(BY_KEY.get(key)?.type ?? '')))

function promptOf(id: string): PromptFile {
  if (!(PROMPT_IDS as readonly string[]).includes(id)) throw notFound(t('desktop.api.noPrompt', { id }))
  return id as PromptFile
}

export function settingsRoutes(ctx: Context, hosts: () => readonly HostResult[] = () => []): Route[] {
  ctx.resource('/v1/settings', () => fileVersion(settingsFile()))
  ctx.resource('/v1/terminal', () => fileVersion(settingsFile()))
  ctx.resource('/v1/prompts', () => PROMPT_IDS.map(id => fileVersion(fileOf(id))))
  return [
    route('GET', '/v1/settings', 'read', () => ok(settingsView())),

    route('GET', '/v1/terminal', 'read', () => {
      const term = terminalOf(load())
      return ok({ choice: term.choice, name: term.name, problem: term.problem })
    }),

    route('PATCH', '/v1/settings', 'admin', async req => {
      const o = objectBody(await req.body())
      if (!Object.keys(o).length) throw invalid('body', 'name at least one setting')
      const rows = check(o)
      const { patch, warning } = autoStartPatch(Object.fromEntries(rows.map(r => [r.key, o[r.key]])), load(), loginsOf(hosts()))
      setMany(patch as Partial<Record<SettingKey, never>>)
      ctx.log.info('settings changed', { keys: Object.keys(patch), values: plainValues(patch), ...(warning ? { warned: true } : {}) })
      return ok({ ...settingsView(), ...(warning ? { warning } : {}) })
    }),

    route('DELETE', '/v1/settings', 'admin', () => {
      resetAll()
      ctx.log.info('settings reset', {})
      return ok(settingsView())
    }),

    route('DELETE', '/v1/settings/{key}', 'admin', req => {
      const key = req.params.key
      const r = BY_KEY.get(key)
      if (!r) throw notFound(t('desktop.api.noSetting', { key }))
      reset(key as SettingKey)
      ctx.log.info('setting reset', { key })
      return ok(settingsView())
    }),

    route('GET', '/v1/prompts', 'read', () => ok({ prompts: PROMPT_IDS.map(viewOf) })),

    route('PUT', '/v1/prompts/{promptId}', 'admin', async req => {
      const id = promptOf(req.params.promptId)
      const body = str(objectBody(await req.body()), 'body', { required: true, empty: true }) ?? ''
      const view = savePrompt(id, body)
      ctx.log.info('prompt saved', { id, chars: body.length, custom: view.custom })
      return ok(view)
    }),

    route('DELETE', '/v1/prompts/{promptId}', 'admin', req => {
      const id = promptOf(req.params.promptId)
      const view = resetPrompt(id)
      ctx.log.info('prompt reset', { id })
      return ok(view)
    }),
  ]
}
