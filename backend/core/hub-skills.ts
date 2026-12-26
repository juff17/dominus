import { join } from 'node:path'

import { isRecord, readJson } from './json.ts'
import { errorMessage, logger } from './log.ts'
import { CLAUDE_DIR } from './paths.ts'
import { t } from './text.ts'

const log = logger('hub-skills')

export const HUB_PLUGIN = 'dominus'
export const HUB_PLUGIN_ID = `${HUB_PLUGIN}@${HUB_PLUGIN}`
export const WORK_SKILL = 'work'

type Read = { missing: true } | { missing: false; value?: unknown }

function readConfig(path: string): Read {
  const r = readJson(path)
  if (r.found) return { missing: false, value: r.value }
  if (r.missing) return { missing: true }
  log.warn('claude config unreadable', { path, err: errorMessage(r.err) })
  return { missing: false }
}

export function pluginInstalled(dir = CLAUDE_DIR): boolean {
  const list = readConfig(join(dir, 'plugins', 'installed_plugins.json'))
  if (list.missing) return false
  const plugins = isRecord(list.value) && isRecord(list.value.plugins) ? list.value.plugins : undefined
  if (plugins && !(HUB_PLUGIN_ID in plugins)) return false
  const settings = readConfig(join(dir, 'settings.json'))
  const value = settings.missing ? undefined : settings.value
  const enabled = isRecord(value) && isRecord(value.enabledPlugins) ? value.enabledPlugins[HUB_PLUGIN_ID] : undefined
  return enabled !== false
}

export const pluginMissing = (): string => t('hub.pluginMissing')

export const skillCommand = (skill: string): string => `/${HUB_PLUGIN}:${skill}`

export const skillAt = (skills: string): string => `^/(?:${HUB_PLUGIN}:)?(?:${skills})\\b`
