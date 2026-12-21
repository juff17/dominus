import { ROLES, type Role } from '../../agents/launch.ts'
import { Scope, isScope } from '../../core/scope.ts'
import { App, type Rule as Automation, live } from '../../settings/automations.ts'

export type Rule = { column: string; role: Role; scope: Scope; isFix: boolean; env: string }

const roleOf = (act: string): Role | undefined => ROLES.find(r => r === act)

export const columnRules = (rules: readonly Automation[], board: string, column: string): Rule[] =>
  live(rules, App.Jira, 'column').flatMap(r => {
    const role = roleOf(r.act)
    return role && r.board === board && r.which === column ? [{ column, role, scope: isScope(r.scope) ? r.scope : Scope.Both, isFix: r.opt === 'fix', env: r.env ?? '' }] : []
  })
