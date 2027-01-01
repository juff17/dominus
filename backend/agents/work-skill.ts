import { pluginInstalled } from '../core/hub-skills.ts'
import { type InstalledSkill, installedSkills } from '../core/skills.ts'
import { t } from '../core/text.ts'
import { type Settings, row } from '../settings/catalog.ts'
import type { CoderId } from './coders/coder.ts'

export type SkillWorld = { plugin: () => boolean; skills: () => readonly InstalledSkill[] }
const HERE: SkillWorld = { plugin: () => pluginInstalled(), skills: () => installedSkills() }

export const LOADS_SKILLS: Record<CoderId, boolean> = { claude: true, antigravity: false }

export type WorkSkill = { skill?: string; refused?: string }

export function workSkill(v: Settings, { asked, coder }: { asked?: string; coder: CoderId }, w: SkillWorld = HERE): WorkSkill {
  const skill = asked ?? v['agents.skill']
  if (!skill || !LOADS_SKILLS[coder]) return {}
  if (skill === row('agents.skill').default) return w.plugin() ? { skill } : {}
  return w.skills().some(s => s.id === skill) ? { skill } : { refused: t('agents.skillGone', { skill }) }
}
