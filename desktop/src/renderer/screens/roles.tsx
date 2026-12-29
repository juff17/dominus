import type { AgentRole } from '../../../../backend/agents/roles.ts'
import { Ink, Tag } from '../parts.tsx'
import { ROLE_LABEL, ROLE_TONE } from './role-model.ts'

export function RoleTag({ role, isColored }: { role?: AgentRole | null; isColored?: boolean }) {
  if (!role) return null
  return (
    <span data-role-tag={role}>
      <Tag>
        {isColored ? (
          <Ink as="b" tone={ROLE_TONE[role]}>
            {ROLE_LABEL[role]}
          </Ink>
        ) : (
          ROLE_LABEL[role]
        )}
      </Tag>
    </span>
  )
}
