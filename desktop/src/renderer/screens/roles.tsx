import type { AgentRole } from '../../../../backend/agents/roles.ts'
import { Tag } from '../parts.tsx'
import { ROLE_LABEL } from './role-model.ts'

export function RoleTag({ role }: { role?: AgentRole | null }) {
  if (!role) return null
  return (
    <span data-role-tag={role}>
      <Tag>{ROLE_LABEL[role]}</Tag>
    </span>
  )
}
