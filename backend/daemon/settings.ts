// Settings and your prompt files under ~/.config/dominus/prompts. A change
// goes through settings.ts, which checks it against its row.

import { mkdirSync } from 'node:fs'
import { dirname } from 'node:path'
import { readTextFile, writeAtomic } from '../core/json.ts'
import { t } from '../core/text.ts'
import { BY_KEY, SECTIONS, type SettingKey, type SettingRow } from '../settings/catalog.ts'
import { AGENTS as PROMPT_IDS, type PromptId, fileOf } from '../settings/prompts.ts'
import { load, parseHosts, parseList, reset, resetAll, setMany, settingsFile, valid } from '../settings/settings.ts'
import { fileVersion } from '../core/versions.ts'
import type { Context } from './context.ts'
import { type Route, invalid, notFound, objectBody, ok, route, str } from './http.ts'

// A row as JSON: a RegExp becomes its source.
function rowView(r: object, values: Record<string, unknown>) {
  const out: Record<string, unknown> = {}
  for (const [k, v] of Object.entries(r)) out[k] = v instanceof RegExp ? v.source : v
  if ('key' in r && typeof r.key === 'string') out.value = values[r.key]
  return out
}

export function settingsView() {
  const values = load() as unknown as Record<string, unknown>
  return { sections: SECTIONS.map(s => ({ id: s.id, group: s.group, name: s.name, where: s.where, rows: s.rows.map(r => rowView(r, values)) })) }
}

// A value as it was meant from what was typed: hosts without their scheme,
// a list with the words it must keep. Done here, so every client's change
// is cleaned up the same way.
function cleaned(r: SettingRow | undefined, v: unknown): unknown {
  const text = typeof v === 'string' ? v : Array.isArray(v) && v.every(x => typeof x === 'string') ? v.join(',') : null
  if (!r || text === null) return v
  if (r.type === 'hosts') return parseHosts(text) ?? v
  if (r.type === 'list') return parseList(r, text) ?? v
  return v
}

// Every key of a change checked before any is saved: its row and its value.
// A change that fails saves nothing.
function check(o: Record<string, unknown>): SettingRow[] {
  for (const [key, value] of Object.entries(o)) o[key] = cleaned(BY_KEY.get(key) as SettingRow | undefined, value)
  const rows = Object.entries(o).map(([key, value]) => {
    const r = BY_KEY.get(key) as SettingRow | undefined
    if (!r) throw invalid(key, t('desktop.api.noSetting', { key }))
    if (!valid(r, value)) throw invalid(key, t('desktop.api.badValue', { key }))
    return r
  })
  return rows
}

const isPrompt = (id: string): id is PromptId => (PROMPT_IDS as readonly string[]).includes(id)

export function settingsRoutes(ctx: Context): Route[] {
  // Changed from the desktop, or by hand in the file.
  ctx.resource('/v1/settings', () => fileVersion(settingsFile()))
  ctx.resource('/v1/prompts', () => PROMPT_IDS.map(id => fileVersion(fileOf(id))))
  return [
    route('GET', '/v1/settings', 'read', () => ok(settingsView())),

    // Every key is checked before any is saved.
    route('PATCH', '/v1/settings', 'admin', async req => {
      const o = objectBody(await req.body())
      if (!Object.keys(o).length) throw invalid('body', 'name at least one setting')
      const rows = check(o)
      // One write: a failure saves none of it.
      setMany(Object.fromEntries(rows.map(r => [r.key, o[r.key]])) as Partial<Record<SettingKey, never>>)
      ctx.log.info('settings changed', { keys: Object.keys(o) })
      return ok(settingsView())
    }),

    // Every setting at once.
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

    route('GET', '/v1/prompts', 'read', () =>
      ok({
        prompts: PROMPT_IDS.map(id => {
          const body = readTextFile(fileOf(id), ctx.log, 'prompt file unreadable') ?? ''
          return { id, path: fileOf(id), body }
        }),
      }),
    ),

    route('PUT', '/v1/prompts/{promptId}', 'admin', async req => {
      const id = req.params.promptId
      if (!isPrompt(id)) throw notFound(t('desktop.api.noPrompt', { id }))
      const body = str(objectBody(await req.body()), 'body', { required: true, empty: true }) ?? ''
      const path = fileOf(id)
      mkdirSync(dirname(path), { recursive: true })
      writeAtomic(path, body)
      ctx.log.info('prompt saved', { id, chars: body.length })
      return ok({ id, path, body })
    }),

  ]
}
