import type { AgentRole } from '../../../../backend/agents/roles.ts'

export const ROLE_LABEL: Record<AgentRole, string> = { worker: 'Worker', reviewer: 'Reviewer', writer: 'Writer', todo: 'Todo', new: 'General', monitor: 'Monitor', logs: 'Logs' }

export const TICKET_ROLE = { work: 'worker', review: 'reviewer' } as const
