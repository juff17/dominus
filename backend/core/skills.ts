import { type Dirent, readFileSync, readdirSync } from 'node:fs'
import { join } from 'node:path'

import { isRecord, readJson, records, str } from './json.ts'
import { errCode, errorMessage, logger } from './log.ts'
import { CLAUDE_DIR } from './paths.ts'

const log = logger('skills')

export type InstalledSkill = { id: string; name: string; plugin: string }

export const SKILL_ID = /^([a-z0-9][\w.-]*:)?[a-z0-9][\w.-]*$/i

const FRONT_NAME = /^---\r?\n(?:[\s\S]*?\r?\n)?name:\s*["']?([^"'\r\n]+?)["']?\s*\r?\n[\s\S]*?---/

function entries(dir: string): Dirent[] {
  try {
    return readdirSync(dir, { withFileTypes: true })
  } catch (err) {
    if (errCode(err) !== 'ENOENT' && errCode(err) !== 'ENOTDIR') log.warn('skills folder unreadable', { path: dir, err: errorMessage(err) })
    return []
  }
}

function nameIn(file: string, folder: string): string | null {
  try {
    const name = readFileSync(file, 'utf8').match(FRONT_NAME)?.[1]?.trim()
    return name && SKILL_ID.test(name) && !name.includes(':') ? name : SKILL_ID.test(folder) ? folder : null
  } catch (err) {
    if (errCode(err) !== 'ENOENT') log.warn('skill unreadable', { path: file, err: errorMessage(err) })
    return null
  }
}

function skillsIn(dir: string, plugin: string): InstalledSkill[] {
  return entries(dir)
    .filter(e => e.isDirectory() || e.isSymbolicLink())
    .flatMap(e => {
      const name = nameIn(join(dir, e.name, 'SKILL.md'), e.name)
      return name ? [{ id: plugin ? `${plugin}:${name}` : name, name, plugin }] : []
    })
}

const readValue = (file: string): unknown => {
  const r = readJson(file)
  if (!r.found && !r.missing) log.warn('claude config unreadable', { path: file, err: errorMessage(r.err) })
  return r.found ? r.value : undefined
}

function pluginName(id: string, path: string): string {
  const manifest = readValue(join(path, '.claude-plugin', 'plugin.json'))
  const name = isRecord(manifest) ? str(manifest.name) : ''
  return SKILL_ID.test(name) && !name.includes(':') ? name : id.split('@')[0]
}

function pluginSkills(dir: string): InstalledSkill[] {
  const list = readValue(join(dir, 'plugins', 'installed_plugins.json'))
  const plugins = isRecord(list) && isRecord(list.plugins) ? list.plugins : {}
  const settings = readValue(join(dir, 'settings.json'))
  const enabled = isRecord(settings) && isRecord(settings.enabledPlugins) ? settings.enabledPlugins : {}
  return Object.entries(plugins).flatMap(([id, installs]) => {
    if (enabled[id] !== true) return []
    const path = str(records(installs).find(i => i.scope === 'user')?.installPath)
    return path ? skillsIn(join(path, 'skills'), pluginName(id, path)) : []
  })
}

export function installedSkills(dir = CLAUDE_DIR): InstalledSkill[] {
  const seen = new Set<string>()
  return [...skillsIn(join(dir, 'skills'), ''), ...pluginSkills(dir)]
    .filter(s => !seen.has(s.id) && seen.add(s.id))
    .sort((a, b) => a.id.localeCompare(b.id))
}

export const skillLine = (id: string): string => `/${id}`
