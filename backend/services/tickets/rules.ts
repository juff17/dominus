import { ROLES, Role } from '../../agents/launch.ts'
import { Scope, isScope, isTesting } from '../../core/scope.ts'
import { App, type Rule as Automation, live } from '../../settings/automations.ts'
import { type Here, rulesHere } from '../../clients/jira/columns.ts'

export type Rule = { column: string; role: Role; scope: Scope; isFix: boolean; env: string }

const roleOf = (act: string): Role | undefined => ROLES.find(r => r === act)

export const columnRules = (rules: readonly Automation[], here: Here, column: string): Rule[] =>
  live(rulesHere(rules, here), App.Jira, 'column').flatMap(r => {
    const role = roleOf(r.act)
    const scope = isScope(r.scope) ? r.scope : Scope.Both
    const env = role === Role.Review && !isTesting(scope) ? '' : (r.env ?? '')
    return role && r.board === here.board && r.which === column ? [{ column, role, scope, isFix: r.opt === 'fix', env }] : []
  })
