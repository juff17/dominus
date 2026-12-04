// Settings, your prompt files and the keymap, as Settings (Alt+S), the
// prompt files under ~/.config/dominus/prompts and Help (Alt+H) show them.
// A change goes through settings.ts, which checks it against its row; a
// keybind is checked for a clash and handed to tmux and Ghostty, as the
// Settings panel does.

import { mkdirSync, writeFileSync } from 'node:fs'
import { dirname } from 'node:path'
import { readTextFile } from '../core/json.ts'
import { t } from '../core/text.ts'
import { BY_KEY, SECTIONS, type SettingKey, type SettingRow } from '../settings/catalog.ts'
import { apply as applyKeys, clash } from '../settings/keybinds.ts'
import { AGENTS as PROMPT_IDS, type PromptId, fileOf } from '../settings/prompts.ts'
import { load, reset, set, valid } from '../settings/settings.ts'
import { keySections } from '../services/keymap.ts'
import type { Context } from './context.ts'
import { type Route, Problem, invalid, notFound, objectBody, ok, route, str } from './http.ts'

// A row as JSON: a RegExp becomes its source.
function rowView(r: object, values: Record<string, unknown>) {
  const out: Record<string, unknown> = {}
  for (const [k, v] of Object.entries(r)) out[k] = v instanceof RegExp ? v.source : v
  if ('key' in r && typeof r.key === 'string') out.value = values[r.key]
  return out
}

export function settingsView() {
  const values = load() as unknown as Record<string, unknown>
  return { sections: SECTIONS.map(s => ({ id: s.id, name: s.name, where: s.where, rows: s.rows.map(r => rowView(r, values)) })) }
}

function change(key: string, value: unknown): string {
  const r = BY_KEY.get(key) as SettingRow | undefined
  if (!r) throw invalid(key, t('desktop.api.noSetting', { key }))
  if (!valid(r, value)) throw invalid(key, t('desktop.api.badValue', { key }))
  if (r.type === 'key') {
    const why = clash(r, String(value))
    if (why) throw new Problem(409, 'key-taken', why)
  }
  set(key as SettingKey, value as never)
  return r.type
}

const isPrompt = (id: string): id is PromptId => (PROMPT_IDS as readonly string[]).includes(id)

// `keys` hands the keybinds to tmux and Ghostty; tests hand it a stand-in.
export function settingsRoutes(ctx: Context, keys: () => string = applyKeys): Route[] {
  return [
    route('GET', '/v1/settings', 'read', () => ok(settingsView())),

    // Every key is checked before any is saved.
    route('PATCH', '/v1/settings', 'admin', async req => {
      const o = objectBody(await req.body())
      if (!Object.keys(o).length) throw invalid('body', 'name at least one setting')
      for (const [key, value] of Object.entries(o)) {
        const r = BY_KEY.get(key)
        if (!r) throw invalid(key, t('desktop.api.noSetting', { key }))
        if (!valid(r, value)) throw invalid(key, t('desktop.api.badValue', { key }))
      }
      const types = Object.entries(o).map(([k, v]) => change(k, v))
      let warning = ''
      if (types.includes('key')) {
        try {
          warning = keys()
        } catch (err) {
          ctx.log.error('keys not applied', { err })
          warning = String(err)
        }
      }
      ctx.log.info('settings changed', { keys: Object.keys(o) })
      return ok({ ...settingsView(), warning: warning ? t('settings.ui.notApplied', { err: warning.slice(0, 120) }) : null })
    }),

    route('DELETE', '/v1/settings/{key}', 'admin', req => {
      const key = decodeURIComponent(req.params.key)
      const r = BY_KEY.get(key)
      if (!r) throw notFound(t('desktop.api.noSetting', { key }))
      reset(key as SettingKey)
      if (r.type === 'key') keys()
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
      writeFileSync(path, body)
      ctx.log.info('prompt saved', { id, chars: body.length })
      return ok({ id, path, body })
    }),

    route('GET', '/v1/keymap', 'read', () => ok({ sections: keySections() })),
  ]
}
