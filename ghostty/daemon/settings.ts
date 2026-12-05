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
import { KEY_ROWS, apply as applyKeys, clash } from '../settings/keybinds.ts'
import { AGENTS as PROMPT_IDS, type PromptId, fileOf } from '../settings/prompts.ts'
import { load, parseHosts, parseList, reset, resetAll, setMany, settingsFile, valid } from '../settings/settings.ts'
import { fileVersion } from '../core/versions.ts'
import { keySections, rebound } from '../services/keymap.ts'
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
  return { sections: SECTIONS.map(s => ({ id: s.id, group: s.group, name: s.name, where: s.where, rows: s.rows.map(r => rowView(r, values)) })) }
}

// A value as the Settings popup would save it from what was typed: hosts
// without their scheme, a list with the words it must keep. Done here, so
// every client's change is cleaned up the same way, not only the TUI's.
function cleaned(r: SettingRow | undefined, v: unknown): unknown {
  const text = typeof v === 'string' ? v : Array.isArray(v) && v.every(x => typeof x === 'string') ? v.join(',') : null
  if (!r || text === null) return v
  if (r.type === 'hosts') return parseHosts(text) ?? v
  if (r.type === 'list') return parseList(r, text) ?? v
  return v
}

// Every key of a change checked before any is saved: its row, its value,
// and for a keybind whether another key already has it, among the values
// as they'll be once the whole change is in (two rows given one key in one
// change clash too). A change that fails saves nothing.
function check(o: Record<string, unknown>): SettingRow[] {
  for (const [key, value] of Object.entries(o)) o[key] = cleaned(BY_KEY.get(key) as SettingRow | undefined, value)
  const rows = Object.entries(o).map(([key, value]) => {
    const r = BY_KEY.get(key) as SettingRow | undefined
    if (!r) throw invalid(key, t('desktop.api.noSetting', { key }))
    if (!valid(r, value)) throw invalid(key, t('desktop.api.badValue', { key }))
    return r
  })
  const after = { ...load(), ...o } as Parameters<typeof clash>[2]
  for (const r of rows) {
    if (r.type !== 'key') continue
    const why = clash(r, String(o[r.key]), after)
    if (why) throw new Problem(409, 'key-taken', why)
  }
  return rows
}

// The keybinds handed to tmux and Ghostty once the file has them: what went
// wrong, or ''. A failure is the answer's warning, never a lost save.
function applied(ctx: Context, keys: () => string): string {
  try {
    return keys()
  } catch (err) {
    ctx.log.error('keys not applied', { err })
    return String(err)
  }
}

const isPrompt = (id: string): id is PromptId => (PROMPT_IDS as readonly string[]).includes(id)

// The keys as Help shows them: a rebound key under its new name.
const keymap = () => rebound(keySections(), load(), KEY_ROWS)

// `keys` hands the keybinds to tmux and Ghostty; tests hand it a stand-in.
export function settingsRoutes(ctx: Context, keys: () => string = applyKeys): Route[] {
  // Changed from the Settings popup, the desktop, or by hand in the file.
  ctx.resource('/v1/settings', () => fileVersion(settingsFile()))
  ctx.resource('/v1/keymap', () => fileVersion(settingsFile()))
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
      const warning = rows.some(r => r.type === 'key') ? applied(ctx, keys) : ''
      ctx.log.info('settings changed', { keys: Object.keys(o) })
      return ok({ ...settingsView(), warning: warning ? t('settings.ui.notApplied', { err: warning.slice(0, 120) }) : null })
    }),

    // Every setting at once; the keybinds go back to tmux and Ghostty too.
    route('DELETE', '/v1/settings', 'admin', () => {
      resetAll()
      const warning = applied(ctx, keys)
      ctx.log.info('settings reset', {})
      return ok({ ...settingsView(), warning: warning ? t('settings.ui.notApplied', { err: warning.slice(0, 120) }) : null })
    }),

    route('DELETE', '/v1/settings/{key}', 'admin', req => {
      const key = req.params.key
      const r = BY_KEY.get(key)
      if (!r) throw notFound(t('desktop.api.noSetting', { key }))
      // A keybind back to its default may land on a key another row took
      // meanwhile, as a change can.
      if (r.type === 'key') {
        const why = clash(r, String(r.default), { ...load(), [key]: r.default } as Parameters<typeof clash>[2])
        if (why) throw new Problem(409, 'key-taken', why)
      }
      reset(key as SettingKey)
      const warning = r.type === 'key' ? applied(ctx, keys) : ''
      ctx.log.info('setting reset', { key })
      return ok({ ...settingsView(), warning: warning ? t('settings.ui.notApplied', { err: warning.slice(0, 120) }) : null })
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

    route('GET', '/v1/keymap', 'read', () => ok({ sections: keymap() })),
  ]
}
