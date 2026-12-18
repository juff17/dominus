import type { AgentRole } from '../../../../backend/agents/roles.ts'
import { ROLE_LABEL } from './role-model.ts'

export function RoleTag({ role }: { role?: AgentRole | null }) {
  if (!role) return null
  return (
    <span class="kind role-tag" data-role-tag={role}>
      {ROLE_LABEL[role]}
    </span>
  )
}
