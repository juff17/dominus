import { ROLES, type Role } from '../../agents/launch.ts'
import { App, type Rule as Automation, live } from '../../settings/automations.ts'

export type Rule = { column: string; role: Role; isFix: boolean; env: string }

const roleOf = (act: string): Role | undefined => ROLES.find(r => r === act)

export const columnRules = (rules: readonly Automation[], board: string, column: string): Rule[] =>
  live(rules, App.Jira, 'column').flatMap(r => {
    const role = roleOf(r.act)
    return role && r.board === board && r.which === column ? [{ column, role, isFix: r.opt === 'fix', env: r.env ?? '' }] : []
  })
