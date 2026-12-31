import { AGY_MODEL_LABELS } from '../../agents/coders/antigravity.ts'
import { CoderId } from '../../agents/coders/coder.ts'
import { t } from '../../core/text.ts'
import { BY_KEY, SECTIONS, type SettingKey, type SettingRow } from '../../settings/catalog.ts'
import { PROMPTS as PROMPT_IDS, type PromptFile, fileOf, resetPrompt, savePrompt, viewOf } from '../../settings/prompts.ts'
import { problemWith } from '../../settings/apps.ts'
import { terminalOf } from '../../settings/terminal.ts'
import { load, parseHosts, parseList, resetAll, setMany, settingsFile, valid } from '../../settings/settings.ts'
import { fileVersion } from '../../core/versions.ts'
import { type InstalledSkill, installedSkills } from '../../core/skills.ts'
import { RowType, skillChoices } from '../../settings/rows.ts'
import type { Context } from '../../server/context.ts'
import { invalid, notFound } from '../../server/http.ts'
import { serving } from '../../server/serve.ts'
import { SETTINGS_API, type SettingsRow } from './api.ts'
import { type Part, resource } from '../../server/module.ts'

const serve = serving(SETTINGS_API)

function rowView(r: object, values: Record<string, unknown>, skills: () => InstalledSkill[]) {
  const out: SettingsRow = {}
  for (const [k, v] of Object.entries(r)) out[k] = v instanceof RegExp ? v.source : v
  if ('key' in r && typeof r.key === 'string') out.value = values[r.key]
  const s = BY_KEY.get(String(out.key))
  if (s?.type === RowType.Skill) out.choices = skillChoices(s, String(out.value), skills())
  if (s?.type === RowType.Choice && s.key.endsWith('.model') && values['general.coder'] === CoderId.Antigravity) {
    out.choices = s.choices.map(c => ({ value: c.value, label: AGY_MODEL_LABELS[c.value] ?? c.label }))
  }
  return out
}

function settingsView(found: () => InstalledSkill[] = installedSkills) {
  const values = load()
  let listed: InstalledSkill[] | undefined
  const skills = () => (listed ??= found())
  return { sections: SECTIONS.map(s => ({ id: s.id, group: s.group, name: s.name, where: s.where, rows: s.rows.map(r => rowView(r, values, skills)) })) }
}

function cleaned(r: SettingRow | undefined, v: unknown): unknown {
  const text = typeof v === 'string' ? v : Array.isArray(v) && v.every(x => typeof x === 'string') ? v.join(',') : null
  if (!r || text === null) return v
  if (r.type === RowType.Hosts) return parseHosts(text) ?? v
  if (r.type === RowType.List) return parseList(r, text) ?? v
  return v
}

function check(o: Record<string, unknown>): SettingRow[] {
  for (const [key, value] of Object.entries(o)) o[key] = cleaned(BY_KEY.get(key) as SettingRow | undefined, value)
  const rows = Object.entries(o).map(([key, value]) => {
    const r = BY_KEY.get(key) as SettingRow | undefined
    if (!r || r.type === RowType.Data) throw invalid(key, t('desktop.api.noSetting', { key }))
    if (!valid(r, value)) throw invalid(key, t('desktop.api.badValue', { key }))
    const problem = r.type === RowType.File && r.exec && value !== '' ? problemWith(value as string) : null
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

export function settingsRoutes(ctx: Context): Part {
  const resources = [
    resource('settings', () => fileVersion(settingsFile())),
    resource('prompts', () => PROMPT_IDS.map(id => fileVersion(fileOf(id)))),
  ]
  const routes = [
    serve('GET /v1/settings', ({ answer }) => answer(200, settingsView())),

    serve('GET /v1/terminal', ({ answer }) => {
      const term = terminalOf(load())
      return answer(200, { choice: term.choice, name: term.name, problem: term.problem })
    }),

    serve('PATCH /v1/settings', ({ body, answer }) => {
      const o = { ...body }
      if (!Object.keys(o).length) throw invalid('body', 'name at least one setting')
      const rows = check(o)
      const patch = Object.fromEntries(rows.map(r => [r.key, o[r.key]]))
      setMany(patch as Partial<Record<SettingKey, never>>)
      ctx.log.info('settings changed', { keys: Object.keys(patch), values: plainValues(patch) })
      return answer(200, settingsView())
    }),

    serve('DELETE /v1/settings', ({ answer }) => {
      resetAll()
      ctx.log.info('settings reset', {})
      return answer(200, settingsView())
    }),

    serve('GET /v1/prompts', ({ answer }) => answer(200, { prompts: PROMPT_IDS.map(viewOf) })),

    serve('PUT /v1/prompts/{promptId}', ({ params, body: { body }, answer }) => {
      const id = promptOf(params.promptId)
      const view = savePrompt(id, body)
      ctx.log.info('prompt saved', { id, chars: body.length, custom: view.custom })
      return answer(200, view)
    }),

    serve('DELETE /v1/prompts/{promptId}', ({ params, answer }) => {
      const id = promptOf(params.promptId)
      const view = resetPrompt(id)
      ctx.log.info('prompt reset', { id })
      return answer(200, view)
    }),
  ]
  return { routes, resources }
}
