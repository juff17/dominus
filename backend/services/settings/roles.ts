import { Role } from '../../agents/launch.ts'
import { type Settings, row } from '../../settings/catalog.ts'

const rowsOf = (role: Role) => (role === Role.Review ? 'tickets.review' : 'tickets.handoff')
const skillRow = (role: Role) => (role === Role.Review ? 'tickets.review.skill' : 'agents.skill')
export const roleSkill = (role: Role): string => row(skillRow(role)).default

export function roleSettings(v: Settings, role: Role): { model: string; mode: string; effort: string; skill: string } {
  const rows = rowsOf(role)
  return { model: v[`${rows}.model`], mode: v[`${rows}.mode`], effort: v[`${rows}.effort`], skill: v[skillRow(role)] }
}
